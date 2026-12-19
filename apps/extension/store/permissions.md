# Permission justifications

| Permission | Kind | Justification (paste into the store form) |
|---|---|---|
| `contextMenus` | required | Adds "Reveal hidden message" and "Hide a message in this image" to the right-click menu on images. This is the main way to use the extension. |
| `activeTab` | required | When the user picks one of those menu items, the extension needs to read that one image from the current tab. activeTab grants this only for the tab and moment of the click, instead of standing access to every site. |
| `<all_urls>` | **optional** host permission, never requested at install | Some sites do not allow extensions to read their images (no CORS headers). Only then, and only after the user presses "Allow access to <site>", the extension requests access to that single site (for example `https://example.org/*`), never to all sites. The user can instead save the image and drop the file, which needs no permission. |

Not requested: `storage`, `downloads`, `scripting`, `tabs`, `clipboardWrite`, host permissions,
content scripts, web-accessible resources. Results are saved through an ordinary `<a download>`
link, and copying uses the standard Clipboard API after a click.
