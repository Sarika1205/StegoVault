# Store listing copy (Chrome Web Store / addons.mozilla.org)

Not submitted. Copy below is ready to paste when a maintainer decides to publish.

## Name

StegoVault: hide it in plain sight

## Short description (Chrome: max 132 characters)

Hide an encrypted message inside an image, or reveal one. Right-click any image. Runs entirely on your device.

## Category

Chrome: Privacy & Security. Firefox: Privacy & Security.

## Long description

StegoVault hides a short text message inside an ordinary-looking picture, protected by a
password. Anyone who opens the picture sees a picture. Only someone with the password can
read the message.

How to use it

- Right-click an image on a web page and choose "Hide a message in this image". Type your
  message and a password. StegoVault creates a new PNG file on your device. The image on the
  web page is not changed.
- Right-click an image and choose "Reveal hidden message", then enter the password.
- No image on a page? Use the toolbar button to open the reveal or hide page and drop a file.

What it does

- Encrypts the message with AES-256-GCM, using a key derived from your password with scrypt.
- Spreads the encrypted bits across pseudo-randomly chosen pixels, changing each by at most one
  level of brightness.
- Shows, as you type, how much of the image you are using and how detectable the change is.

What it does not do

- It does not upload anything. There is no server. Images, messages and passwords never leave
  your browser.
- It does not survive recompression. Messaging apps and social networks recompress photos, which
  destroys the hidden message. Send the PNG as a file or document instead.
- It does not defeat a determined forensic analyst. Hiding a lot of data in a small image is
  statistically detectable. The meter tells you when you are in that range.
- It cannot protect a weak password. Very weak passwords are refused.

Permissions

- "contextMenus" adds the two right-click entries on images.
- "activeTab" lets the extension read the image you right-clicked, in the tab you are using, at
  the moment you click.
- No access to your browsing data. If a site does not let extensions read its images, StegoVault
  explains this and offers two choices: grant access to that one site (you can revoke it any
  time), or save the image and drop the file in.

Open source: https://github.com/Sarika1205/hide-text-in-image-steganography-lsb-xor
The same files can be opened in the web app:
https://sarika1205.github.io/hide-text-in-image-steganography-lsb-xor/

## Tamil short description

ஒரு படத்திற்குள் குறியாக்கப்பட்ட செய்தியை மறைக்கவும், அல்லது வெளிப்படுத்தவும். எந்தப் படத்தின் மீதும் வலது-கிளிக் செய்யவும். முழுவதும் உங்கள் சாதனத்திலேயே இயங்குகிறது.
