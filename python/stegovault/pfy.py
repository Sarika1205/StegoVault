"""Prefix-stable partial Fisher–Yates ``PFY(k, N)`` (FORMAT.md §4.3).

Three implementations that MUST agree element for element:

* :class:`LazyPFY` — the literal sequential algorithm with a sparse dict for
  the virtual array ``a`` (cheap when few elements are consumed).
* :func:`pfy_dense` — the literal algorithm with a dense list (tests only).
* :func:`pfy_prefix` — a vectorised numpy evaluation used in production.

How :func:`pfy_prefix` works. Let ``j_i = i + rand_below(N - i)``. The value
emitted at step ``i`` is ``a[j_i]`` just before the swap. A position ``p >= i``
is only written by earlier steps ``k < i`` with ``j_k = p``, and such a step
stores there the value that position ``k`` held at time ``k``. So with

    last[i] = latest k < i with j_k == j_i       (or none)
    prev[k] = latest k' < k with j_k' == k       (or none)
    W(k)    = k if prev[k] is none else W(prev[k])   (value at position k at time k)

the output is ``e_i = j_i`` if ``last[i]`` is none, else ``W(last[i])``.
``last`` and ``prev`` come from one sort of ``(j, i)`` pairs; ``W`` is resolved
by pointer jumping. Everything is O(K log K) time and O(K) memory in numpy —
the virtual array is never materialised, so memory stays proportional to the
number of draws (FORMAT.md §8 memory bound), never to ``N``.
"""

from __future__ import annotations

import numpy as np

from .prng import PRNG, rand_below_seq


class LazyPFY:
    """Sequential, lazily consumed PFY with a sparse virtual array."""

    def __init__(self, key: bytes | bytearray, n: int) -> None:
        if n < 1:
            raise ValueError("PFY: N must be >= 1")
        self._rng = PRNG(key)
        self._n = n
        self._i = 0
        self._a: dict[int, int] = {}

    def __iter__(self) -> LazyPFY:
        return self

    def __next__(self) -> int:
        i = self._i
        if i >= self._n:
            raise StopIteration
        j = i + self._rng.rand_below(self._n - i)
        a = self._a
        ai = a.get(i, i)
        aj = a.get(j, j)
        a[j] = ai
        a.pop(i, None)  # position i is never read again
        self._i = i + 1
        return aj

    def take(self, count: int) -> list[int]:
        return [next(self) for _ in range(min(count, self._n - self._i))]


def pfy_dense(key: bytes | bytearray, n: int, count: int) -> list[int]:
    """Literal dense Fisher–Yates; reference for tests."""
    rng = PRNG(key)
    a = list(range(n))
    out = []
    for i in range(min(count, n)):
        j = i + rng.rand_below(n - i)
        a[i], a[j] = a[j], a[i]
        out.append(a[i])
    return out


def pfy_prefix(key: bytes | bytearray, n: int, count: int) -> np.ndarray:
    """First ``count`` elements of ``PFY(key, n)`` as an int64 array (vectorised)."""
    count = min(count, n)
    if count <= 0:
        return np.zeros(0, dtype=np.int64)
    idx = np.arange(count, dtype=np.int64)
    j = idx + rand_below_seq(key, n, count)

    # Sort steps by (target position j, step index i).
    # Keys are unique, so a plain value sort (much faster than argsort) suffices.
    skeys = np.sort(j * count + idx)
    sj = skeys // count
    si = skeys - sj * count

    # last[i]: previous step that targeted the same position.
    last = np.full(count, -1, dtype=np.int64)
    same = sj[1:] == sj[:-1]
    last[si[1:][same]] = si[:-1][same]

    # prev[k]: latest step k' < k whose target was position k. Within the sorted
    # group of target k, the steps i < k come in ascending order, so the last of
    # them (i.e. the last entry of the masked group) is prev[k].
    m = (si < sj) & (sj < count)
    mj = sj[m]
    mi = si[m]
    ends = np.ones(len(mj), dtype=bool)
    ends[:-1] = mj[1:] != mj[:-1]
    ptr = idx.copy()  # roots (no prev) point to themselves
    ptr[mj[ends]] = mi[ends]

    # Pointer jumping on the non-root entries only: ptr[k] -> root = W(k).
    sub = mj[ends]
    while len(sub):
        p = ptr[sub]
        q = ptr[p]
        moving = p != q
        if not moving.any():
            break
        ptr[sub] = q
        sub = sub[moving]

    has_last = last >= 0
    return np.where(has_last, ptr[np.where(has_last, last, 0)], j)
