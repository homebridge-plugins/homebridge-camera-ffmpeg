---
title: D-Link DCS-8300LH
author: papadakn
date: 2023-12-10
---
**Homebridge Config**

```json
{
	"name": "Kitchen",
	"manufacturer": "D-Link",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/stream1",
		"maxWidth": 1920,
		"maxHeight": 1080
	}
}
```
