import cv2
import numpy as np
import os
import matplotlib.pyplot as plt

# ASCII character mappings
d = {chr(i): i for i in range(255)}
c = {i: chr(i) for i in range(255)}

# Configuration
key = "key123"
img_path = "stego_image.png"
msg_len = 9  # Must match length of hidden message

# Check if stego image exists
if not os.path.exists(img_path):
    raise FileNotFoundError("Image not found:", img_path)

img = cv2.imread(img_path)

# Display encoded image
plt.imshow(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
plt.title("Encoded Image")
plt.axis('off')
plt.show()

# Decode message from image
n, m, z = 0, 0, 0
kl = 0
out = ""

for i in range(msg_len):
    val = 0
    for b in range(8):
        bit = img[n, m, z] & 1
        val = (val << 1) | bit
        z = (z + 1) % 3
        if z == 0:
            m += 1
            if m == img.shape[1]:
                m = 0
                n += 1
    out += c[val ^ d[key[kl]]]
    kl = (kl + 1) % len(key)

print("Hidden message:", out)
