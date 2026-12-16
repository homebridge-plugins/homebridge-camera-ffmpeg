---
title: Raspberry Pi Camera with libcamera
comment: with a NoIR tuning file
author: nsayer
date: 2024-05-12
---
**Homebridge Config**

```json
{
	"platform": "Camera-ffmpeg",
	"name": "Camera FFmpeg",
	"videoProcessor": "/path/to/fakeffmpeg",
	"cameras": [
		{
			"name": "Pi Camera",
			"videoConfig": {
				"source": "video",
				"stillImageSource": "still",
				"maxStreams": 1,
				"vcodec": "libx264"
			}
		}
	]
}
```

**Additional Information**

This uses the camera through libcamera, which allows tuning files such as the one for NoIR cameras. `videoProcessor` points to a shell script that pipes the output of `libcamera-vid` or `libcamera-jpeg` into FFmpeg. `videoProcessor` is a platform setting, so it goes at the top level, not in `videoConfig`.

The `fakeffmpeg` script:

```sh
#! /bin/sh

export TUNE=/usr/share/libcamera/ipa/rpi/pisp/imx219_noir.json
killall libcamera-vid
option=$1; shift
if [ $option = video ]; then
libcamera-vid -n --tuning-file $TUNE --codec yuv420 --width 1280 --height 720 --framerate 15 -t 0 -o - | exec ffmpeg -f rawvideo -pix_fmt yuvj420p -s:v 1280x720 -framerate 15 -i - "$@"
elif [ $option = still ]; then
libcamera-jpeg -n --tuning-file $TUNE --width 1280 --height 720 -t 1 -o - | exec ffmpeg -i - "$@"
else
exec ffmpeg $option $@
fi
```

Change `TUNE` to the tuning file for your camera's sensor.
