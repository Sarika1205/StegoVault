import cv2
import numpy as np
import os
import matplotlib.pyplot as plt

# ASCII character mappings
d = {chr(i): i for i in range(255)}
c = {i: chr(i) for i in range(255)}

# Configuration
text = "Secret123"
key = "key123"
img_path = "input.jpg"
out_path = "stego_image.png"

# Check if input image exists
if not os.path.exists(img_path):
    raise FileNotFoundError("Image not found:", img_path)

img = cv2.imread(img_path)
img_enc = img.copy()

# Display original image
plt.imshow(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
plt.title("Original Image")
plt.axis('off')
plt.show()

# Embed encrypted text into image using LSB
n, m, z = 0, 0, 0
kl = 0

for i in range(len(text)):
    val = d[text[i]] ^ d[key[kl]]
    for b in range(8):
        bit = (val >> (7 - b)) & 1
        img_enc[n, m, z] = (img_enc[n, m, z] & 254) | bit
        z = (z + 1) % 3
        if z == 0:
            m += 1
            if m == img.shape[1]:
                m = 0
                n += 1
    kl = (kl + 1) % len(key)

# Save encoded image
cv2.imwrite(out_path, img_enc)
print("Message embedded into:", out_path)

# Display encoded image
plt.imshow(cv2.cvtColor(img_enc, cv2.COLOR_BGR2RGB))
plt.title("Encoded Image")
plt.axis('off')
plt.show()
