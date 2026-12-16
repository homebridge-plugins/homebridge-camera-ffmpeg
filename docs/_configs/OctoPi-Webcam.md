---
title: OctoPi webcam
author: reboot81
date: 2025-01-26
---
**Homebridge Config**

```json
{
	"name": "OctoPi Camera",
	"videoConfig": {
		"source": "-i http://OCTOPI-IP:8080/video",
		"stillImageSource": "-i http://OCTOPI-IP:8080/snapshot",
		"vcodec": "copy",
		"maxWidth": 1280,
		"maxHeight": 720,
		"maxFPS": 25,
		"audio": false
	}
}
```

**Additional Information**

Tested with OctoPi 1.0.0cam (build 2024.11.05.100055) and its new camera stack. It should work with any camera that OctoPi serves.
