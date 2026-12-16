---
title: Mobotix M26 / T26
comment: with two-way audio
author: klaus-schauer
date: 2025-07-23
---
**Homebridge Config**

```json
{
	"name": "Mobotix M26/T26",
	"videoConfig": {
		"source": "-f mxg -i http://USERNAME:PASSWORD@CAMERA-IP/control/faststream.jpg?stream=MxPEG",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/cgi-bin/image.jpg",
		"maxStreams": 3,
		"maxWidth": 1920,
		"maxHeight": 1080,
		"maxFPS": 30,
		"audio": true,
		"returnAudioTarget": "-ac 1 -ar 8000 -af volume=+6dB -acodec pcm_mulaw -f rtp rtp://239.168.100.100:5656"
	}
}
```

**Additional Information**

To talk through the camera from the Home app, turn on "RTP Pager" in the Mobotix configuration, so the camera receives the RTP multicast address in `returnAudioTarget`. Adjust the volume as needed.
