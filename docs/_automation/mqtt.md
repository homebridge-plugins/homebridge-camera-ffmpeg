---
title: MQTT-based Automation
order: 2
---
### Setup

Set `mqtt` in your config to be the host or IP of your MQTT broker. The MQTT client will not start without this set. You can also set `portmqtt` if your broker listens on a port other than the default 1883. Set the topics and messages used by your camera in the `mqtt` of your camera config.

### Usage

To trigger the motion sensor publish to topic configured in `motionTopic` using the message defined in `motionMessage`.

If you publish the message in `motionResetMessage` to `motionResetTopic` it will reset the motion sensor. If you plan to use this function, it is recommended to set `motionTimeout` under the camera to `0` to disable the automatic reset of the motion sensor.

Doorbell activation is also available by publishing to topic in `doorbellTopic` with the message from `doorbellMessage`.

In all cases, if you have no message configured, the name of your camera will be expected as the message instead.

### Knowing when the camera is in use

Set `streamTopic` in the camera's `mqtt` section, and the plugin publishes `ON` to that topic while the camera sends video to HomeKit, for live view or a HomeKit Secure Video recording, and `OFF` when it stops. Use it, for example, to turn on infrared lights only while they are needed. The message is retained, so a device that connects later learns the current state, and the plugin publishes the state again each time it connects to the broker.

```json
"mqtt": {
  "streamTopic": "nursery/camera/streaming"
}
```

### Matching parts of a message

Many devices publish JSON or text that changes with every event, such as a time stamp, so no fixed message can match it. For these, set `motionMessageRegExp`, `motionResetMessageRegExp` or `doorbellMessageRegExp` to a regular expression. The event fires when the expression is found anywhere in the message; use `^` and `$` to match the whole message. When both are set, the regular expression is used instead of the fixed message.

The expressions use [RE2 syntax](https://github.com/google/re2/wiki/Syntax), which is checked in a time proportional to the message, so a long or unusual message cannot slow Homebridge down. RE2 has no lookarounds or back-references. An invalid expression is reported in the log at startup, and the fixed message is used instead.

In JSON, write each `"` and `\` of the expression as `\"` and `\\`. In the Homebridge UI, type the expression as it is.

A Dahua VTO door station, whose bridge publishes `{ "Action": "Start", "Code": "CallNoAnswered", ... }` when the call button is pressed:

```json
"mqtt": {
  "doorbellTopic": "DahuaVTO/CallNoAnswered/Event",
  "doorbellMessageRegExp": "\"Action\"\\s*:\\s*\"Start\""
}
```

A zigbee2mqtt motion sensor, which publishes `{"battery":100,"occupancy":true,...}`:

```json
"mqtt": {
  "motionTopic": "zigbee2mqtt/Motion Sensor",
  "motionMessageRegExp": "\"occupancy\"\\s*:\\s*true",
  "motionResetTopic": "zigbee2mqtt/Motion Sensor",
  "motionResetMessageRegExp": "\"occupancy\"\\s*:\\s*false"
}
```

When the sensor reports the end of motion itself, as this one does, set the camera's `motionTimeout` to `0` so the plugin does not reset the motion sensor on its own.

### Config Example

```json
{
  "platform": "Camera-ffmpeg",
  "mqtt": "127.0.0.1",
  "cameras": [
    {
      "name": "Camera name",
      "motion": true,
      "motionTimeout": 1,
      "videoConfig": {
        "source": "-i http://10.0.0.1",
        "stillImageSource": "-i http://10.0.0.1",
        "maxStreams": 5,
        "maxWidth": 1280,
        "maxHeight": 720,
        "maxFPS": 15,
        "maxBitrate": 1000
      },
      "mqtt": {
        "motionTopic": "home/camera",
        "motionMessage": "ON",
        "motionResetTopic": "home/camera",
        "motionResetMessage": "OFF",
        "doorbellTopic": "home/doobell",
        "doorbellMessage": "ON"
      }
    }
  ]
}
```

### Legacy Compatibility

The way MQTT support works was changed significantly in version 3.10. If you need compatibility with the way prior versions worked, you can follow the below example, substituting `homebridge` in the `mqtt` section for whatever `topic` you had configured.

### Legacy Compatibility Config Example

```json
{
  "platform": "Camera-ffmpeg",
  "mqtt": "127.0.0.1",
  "cameras": [
    {
      "name": "Camera name",
      "motion": true,
      "videoConfig": {
        "source": "-i http://10.0.0.1",
      }
      "mqtt": {
        "motionTopic": "homebridge/motion",
        "motionResetTopic": "homebridge/motion/reset",
        "doorbellTopic": "homebridge/doobell"
      }
    }
  ]
}
```
