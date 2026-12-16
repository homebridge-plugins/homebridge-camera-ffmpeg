---
title: Wanscam HW0043
author: kristianrl
date: 2024-11-02
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "Wanscam",
	"motion": false,
	"videoConfig": {
		"source": "-i rtsp://CAMERA-IP/11",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/tmpfs/auto.jpg",
		"maxStreams": 1,
		"maxFPS": 5
	}
}
```

**Additional Information**

Likely works with other Wanscam models too.
