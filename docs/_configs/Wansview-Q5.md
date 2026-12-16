---
title: Wansview Q5
author: rfenaux
date: 2022-12-11
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"videoConfig": {
		"source": "-rtsp_transport tcp -re -i rtsp://USERNAME:PASSWORD@CAMERA-IP:PORT/live/ch0",
		"stillImageSource": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:PORT/live/ch0",
		"maxStreams": 2,
		"maxWidth": 1920,
		"maxHeight": 1080,
		"maxFPS": 15,
		"forceMax": true,
		"vcodec": "libx264 -preset ultrafast",
		"audio": true
	}
}
```
