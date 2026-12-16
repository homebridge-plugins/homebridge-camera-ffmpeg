---
title: Panasonic BB-HCM735
author: sjauroyou
date: 2023-03-14
---
**Homebridge Config**

```json
{
	"name": "Side Cam",
	"manufacturer": "Panasonic",
	"model": "BB-HCM735",
	"motion": true,
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP/MediaInput/mpeg4",
		"maxWidth": 0,
		"maxHeight": 0,
		"maxFPS": 10,
		"maxBitrate": 2048
	}
}
```
