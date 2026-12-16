---
title: Swann DVR8-4575
comment: with PRO-1080MSB-BNC cameras
author: mag911
date: 2025-08-08
---
**Homebridge Config**

```json
{
	"name": "Swann 01",
	"videoConfig": {
		"source": "-rtsp_transport tcp -i rtsp://DVR-IP:554/ch01/0",
		"stillImageSource": "-i rtsp://DVR-IP:554/ch01/1",
		"maxWidth": 1920,
		"maxHeight": 1080,
		"maxFPS": 25,
		"forceMax": true,
		"vcodec": "copy",
		"audio": false
	}
}
```

**Additional Information**

Six PRO-1080MSB-BNC coax cameras on a DVR8-4575 connected by Ethernet, with Homebridge 1.11.0 on a Raspberry Pi 5 and FFmpeg 5.1.6. Add a camera for each channel: `ch01` to `ch06` here. `/0` is the main stream and `/1` the substream.
