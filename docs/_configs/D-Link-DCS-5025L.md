---
title: D-Link DCS-5025L
comment: and DCS-5020L
author: UnlikelyDuck
date: 2022-06-20
---
**Homebridge Config**

```json
{
	"name": "Webcam",
	"videoConfig": {
		"source": "-f mjpeg -i http://USERNAME:PASSWORD@CAMERA-IP/mjpeg.cgi",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/image/jpeg.cgi",
		"maxWidth": 800,
		"maxHeight": 450,
		"maxFPS": 30
	}
}
```

**Additional Information**

The camera supports 1280x720, but the stream fails unless `maxWidth` and `maxHeight` are 800x450 or lower.

**D-Link DCS-5020L** (from cbrunnkvist)

The DCS-5020L is similar. `-re` and the `max*` settings gave a stable frame rate, and audio comes from a second input:

```json
{
	"name": "D-Link 5020L",
	"videoConfig": {
		"source": "-re -f mjpeg -i http://USERNAME:PASSWORD@CAMERA-IP/video/mjpg.cgi -i http://USERNAME:PASSWORD@CAMERA-IP/audio.cgi",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/image/jpeg.cgi",
		"maxStreams": 3,
		"maxWidth": 640,
		"maxHeight": 480,
		"maxFPS": 30,
		"vcodec": "h264_omx",
		"audio": true
	}
}
```

`h264_omx` is the hardware encoder of older Raspberry Pi systems. Use `libx264` elsewhere.
