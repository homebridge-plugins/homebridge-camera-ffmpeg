---
title: 7Links PX-1279
comment: with snapshots that refresh
author: nds2204
date: 2023-04-18
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "7Links",
	"model": "PX-1279",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/h264",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/cgi/mjpg/mjpg.cgi",
		"maxWidth": 1280,
		"maxHeight": 1024,
		"maxFPS": 10,
		"audio": true
	}
}
```

**Additional Information**

Taking snapshots from the camera's MJPEG stream keeps them up to date. Over 2.4 GHz Wi-Fi, the first frames of a stream took about 5.7 seconds.
