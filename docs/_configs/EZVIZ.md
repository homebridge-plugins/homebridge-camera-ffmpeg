---
title: EZVIZ cameras
comment: reported to work with all models
author: jaranor
date: 2024-10-25
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "EZVIZ",
	"switches": false,
	"videoConfig": {
		"source": "-rtsp_transport tcp -i rtsp://admin:VERIFICATION-CODE@CAMERA-IP/h264_stream",
		"stillImageSource": "-rtsp_transport tcp -i rtsp://admin:VERIFICATION-CODE@CAMERA-IP/h264_stream",
		"audio": true
	}
}
```

**Additional Information**

The password is the verification code on the label under the camera: six capital letters.

The stream is at most 1280x720 at 30 fps, even when the camera records at a higher resolution, so leave `maxWidth`, `maxHeight` and `maxFPS` at 0.
