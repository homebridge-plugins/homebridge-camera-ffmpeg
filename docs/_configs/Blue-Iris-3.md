---
title: Blue Iris
comment: with motion events over MQTT
author: jlg89
date: 2022-10-06
---
**Homebridge Config**

```json
{
	"platform": "Camera-ffmpeg",
	"name": "Camera FFmpeg",
	"mqtt": "127.0.0.1",
	"cameras": [
		{
			"name": "Camera 1",
			"manufacturer": "August",
			"model": "Doorbell Cam Pro",
			"motion": true,
			"videoConfig": {
				"source": "-rtsp_transport tcp -re -i rtsp://BLUE-IRIS-IP:5000/Doorbell01",
				"stillImageSource": "-i http://BLUE-IRIS-IP:5000/image/Doorbell01?q=75",
				"maxWidth": 480,
				"maxHeight": 640,
				"audio": true,
				"debug": false,
				"vcodec": "libx264"
			},
			"mqtt": {
				"motionTopic": "BlueIris/MotionAlarm/Doorbell01/",
				"motionMessage": "ON",
				"motionResetTopic": "BlueIris/MotionAlarm/Doorbell01/",
				"motionResetMessage": "OFF"
			}
		}
	]
}
```

**Additional Information**

The Blue Iris server collects the camera streams and detects motion. This configuration brings its streams into HomeKit and uses its MQTT alerts as motion events.

`BLUE-IRIS-IP` is the Blue Iris server, and `Doorbell01` is the camera's short name in Blue Iris (shown in the header of its video window). This example streams an August Doorbell Cam Pro. Adjust `maxWidth`, `maxHeight` and the rest to the camera's settings in Blue Iris. Try `"vcodec": "copy"` first, because it uses less CPU; this camera needed `libx264`.

If audio is not enabled for the camera in Blue Iris, set `"audio": false`, or the stream will always fail to load.

This needs an MQTT broker, for example Mosquitto (`sudo apt-get install mosquitto mosquitto-clients`). Set `allow_anonymous true` in `/etc/mosquitto/mosquitto.conf` unless you configure authentication. See [MQTT]({{ site.baseurl }}/automation/mqtt.html) for the plugin's MQTT settings.

**Blue Iris configuration**

In Blue Iris Settings → Web server → Advanced:

1. Add the IP address of the Homebridge server with a leading caret (`^`), so the URLs need no user name and password. This requires a user account named "admin", without admin privileges (see the Blue Iris documentation).
2. Uncheck "Use secure session keys and login page".

In Blue Iris Settings → Digital IO and IoT → MQTT, enter your MQTT broker, check "Enabled", and use the "Test" button to check the connection.

In the settings of the camera, on the Alerts tab:

1. Click "On alert" and add an "MQTT topic" action.
2. Set the MQTT topic to the `motionTopic` above.
3. Set "Post/payload" to the `motionMessage` above.
4. Click OK.
5. Click "On reset" and repeat these steps, with "Post/payload" set to the `motionResetMessage`.
