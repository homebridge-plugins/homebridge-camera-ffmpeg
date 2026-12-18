# Camera catalogue build report

Written by `scripts/build-catalog.mjs`; do not edit.

- Shared configurations read: 167, with 173 cameras
- Templates: 139 (139 from shared configurations, 0 brand patterns)
- Configurations left out: 23

## Configurations left out

| File | Why |
|---|---|
| AirBeam-2.md | the source cannot be shown as fields (severalInputs) |
| Amcrest-IP2M-841.md | the source cannot be shown as fields (unknownOption) |
| Amcrest-IP3M-HX2W.md | the address carries a authbasic the template cannot hold |
| Amcrest-IP8M-2496E.md | the address has more than one @, so where the host starts is unclear |
| Amcrest-IPM-721W-2.md | the address carries a authbasic the template cannot hold |
| Amcrest-IPM-721W.md | the address has an address or an @ after the host |
| Blue-Iris-2.md | the address has a space in it |
| D-Link-932L.md | the source cannot be shown as fields (severalInputs) |
| EZVIZ-C8T-C8C.md | the address has more than one @, so where the host starts is unclear |
| Foscam-DBW5.md | the address has a port that is not a number |
| Hikam-S5.md | it holds no camera |
| Intelbras-im3.md | the address has a space in it |
| IP-Webcam-App.md | the source cannot be shown as fields (severalInputs) |
| Logitech-C525-USB-camera.md | the source cannot be shown as fields (severalInputs) |
| Raspberry-Pi-camera-v1.3.md | its JSON does not parse |
| Raspberry-Pi-HQ-Camera.md | the source cannot be shown as fields (severalInputs) |
| Raspberry-Pi-libcamera.md | the source cannot be shown as fields (noInput) |
| Reolink-camera.md | its JSON does not parse |
| ReoLink-RLC-422.md | the source cannot be shown as fields (noInput) |
| Sercomm-iCamera2.md | the address has a space in it |
| Toadi-Automatic-Mower.md | the source cannot be shown as fields (unknownOption) |
| ZNV-ZDIE-2121W-N3T-A.md | the source cannot be shown as fields (noInput) |
| Zoneminder.md | the address has a space in it |

## Settings left out of a template

| File | Setting | Why |
|---|---|---|
| August-Doorbell-Cam-Version-1.md | stillImageSource | the stillImageSource cannot be shown as fields (unknownOption) |
| Jawa-Z_22047.md | stillImageSource | the stillImageSource cannot be shown as fields (noInput) |
| Mobotix-M26-T26.md | returnAudioTarget | it sends to an address of its own, which a template cannot hold |
| TP-Link-C200.md | stillImageSource | the address has a space in it |

## Notes left out

| File | Why |
|---|---|
| IeGeek-IP-camera.md | the notes name an address, a user name or a password |
| Instar-IN-9008.md | the notes name an address, a user name or a password |
