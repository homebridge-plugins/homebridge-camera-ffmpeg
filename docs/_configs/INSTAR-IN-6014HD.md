---
title: INSTAR IN-6014HD
author: Anonymous
date: 2024-09-11
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"model": "IN-6014HD",
	"firmwareRevision": "3.1.2.69",
	"motion": true,
	"switches": true,
	"videoConfig": {
		"source": "-rtsp_transport tcp -i rtsp://USERNAME:PASSWORD@CAMERA-IP/11",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP:PORT/tmpfs/snap.jpg",
		"maxStreams": 4,
		"forceMax": true,
		"audio": true
	}
}
```
