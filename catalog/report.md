# Camera catalogue build report

Written by `scripts/build-catalog.mjs`; do not edit.

- Shared configurations read: 167, with 172 cameras
- Templates: 154 (141 from shared configurations, 13 brand patterns)
- Configurations left out: 20

## Configurations left out

| File | Why |
|---|---|
| AirBeam-2.md | the source has more than one input, such as a separate one for sound |
| Amcrest-IP2M-841.md | the source uses an FFmpeg option the settings page keeps as text |
| Amcrest-IP3M-HX2W.md | the address carries authbasic=, which a template cannot hold |
| Amcrest-IPM-721W-2.md | the address carries authbasic=, which a template cannot hold |
| Amcrest-IPM-721W.md | the address has an address or an @ after the host |
| Blue-Iris-2.md | the address has a space in it |
| D-Link-932L.md | the source has more than one input, such as a separate one for sound |
| Foscam-DBW5.md | the address has a port that is not a number |
| Hikam-S5.md | it describes a setup in words and holds no configuration |
| Intelbras-im3.md | the address has a space in it |
| IP-Webcam-App.md | the source has more than one input, such as a separate one for sound |
| Logitech-C525-USB-camera.md | the source has more than one input, such as a separate one for sound |
| Raspberry-Pi-camera-v1.3.md | its JSON does not parse |
| Raspberry-Pi-HQ-Camera.md | the source has more than one input, such as a separate one for sound |
| Raspberry-Pi-libcamera.md | it uses another plugin's source names (video, still), not FFmpeg inputs |
| Reolink-camera.md | its JSON does not parse |
| Sercomm-iCamera2.md | the address has a space in it |
| Toadi-Automatic-Mower.md | the source uses an FFmpeg option the settings page keeps as text |
| Vivint-Doorbell-Camera-Pro.md | the address has a port that is not a number |
| Zoneminder.md | the address has a space in it |

## Settings left out of a template

| File | Setting | Why |
|---|---|---|
| August-Doorbell-Cam-Version-1.md | stillImageSource | the stillImageSource uses an FFmpeg option the settings page keeps as text |
| Jawa-Z_22047.md | stillImageSource | the stillImageSource has no -i input |
| Mobotix-M26-T26.md | returnAudioTarget | it sends to an address of its own, which a template cannot hold |
| TP-Link-C200.md | stillImageSource | the address has a space in it |

## Notes left out

| File | Why |
|---|---|
| IeGeek-IP-camera.md | the notes name an address, a user name or a password |
| Instar-IN-9008.md | the notes name an address, a user name or a password |
