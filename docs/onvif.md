---
layout: page
title: ONVIF
permalink: /onvif/
---
Many IP cameras answer ONVIF, a standard way to find a camera on the network, read its stream addresses, and hear about its own motion detection and doorbell button. The settings page uses ONVIF to add and link cameras. The plugin still streams from the camera's stream address, as for any camera; at run time it uses ONVIF only for the camera's events.

### Finding a Camera

On the settings page, select **ADD CAMERA**, then **SEARCH WITH ONVIF**. The search asks every network of the Homebridge computer for ONVIF cameras, for about four seconds, and lists them as they answer, with their address. A camera that is already one of yours is marked **Already added**.

![The ONVIF search, with two cameras found]({{ site.baseurl }}/assets/settings-onvif-search.png)

When the camera is not listed, enter its IP address or host name under **Camera not listed?**, with the port if it is not 80, and select **CHECK THIS ADDRESS**.

### Signing In

Enter the camera's user name and password. Some cameras keep their ONVIF users apart from the users of their web page: use an account created for ONVIF if your camera has one. The page signs in with WS-UsernameToken, and with HTTP Digest when the camera asks for it, and shows each step as it goes: reaching the camera, signing in, reading its details, reading its streams.

ONVIF sign-in carries the time, and a camera turns it down when its clock is far off. The page reads the camera's clock first and signs in on the camera's time, so a wrong clock does not stop it. When the clock is more than five minutes off, it says so, for example: "The camera's clock is 2 h 13 min off. Sign-in was adjusted for it; recordings on the camera itself may show the wrong time." Set the camera's time, or point it at a time server, to fix that.

### Choosing the Streams

The page lists the camera's profiles as two choices: the **Main stream (live view and recording)** and the **Small stream (motion analysis and quick checks)**, with their codec, size, frame rate, bitrate and sound. H.264 streams are chosen first. HomeKit needs H.264, so a camera that offers H.265 only works, but Homebridge has to convert its video, which takes a lot of CPU; a graphics chip can do it, on the Video tab. **Use the camera's snapshot address** takes still pictures from the camera rather than from the video. Left unticked, they come from the video, and the camera is added with `onvif.ignoreSnapshot`.

### Checking and Naming

The last step plays a preview of the camera, and asks for its name and whether to send its sound, use its own motion detection, make it a doorbell, and record with HomeKit Secure Video. For a camera that sends H.264 it also offers **Pass the camera's video through**, recommended because Homebridge then does not have to convert the live view; it is off until you tick it, and can be changed later on the Video tab. **ADD CAMERA** then adds it with a normal stream address, as for any camera, and an `onvif` block with the camera's ONVIF address, user name, password and profiles. Its manufacturer, model, serial number and firmware version are left empty, for the Home app to show what the camera reports; see [The Camera's Details in the Home App](#the-cameras-details-in-the-home-app). When the camera's brand and model are in the settings page's list of camera models, the page says so, and takes from the list only what ONVIF does not give. Select **SAVE** to keep it.

When the camera gives an address that Homebridge cannot reach, such as one on another network, the page says so and uses the address where the camera answered.

### Linking a Camera

A camera added another way can be linked later, on its **Camera** tab:

- **LINK TO ONVIF…** asks for the **ONVIF address**, such as `http://192.168.1.21/onvif/device_service`, the **ONVIF username** and the **ONVIF password**.
- **Main stream profile** and **Small stream profile** say which of the camera's profiles the stream addresses come from.
- **REFRESH FROM CAMERA** reads the camera again and lists what differs from the settings, such as a new stream address or picture address after the camera's IP address changed, before changing anything: **APPLY CHANGES** or **KEEP AS IT IS**.
- **UNLINK** removes the link. The stream addresses stay as they are; the camera's own motion detection and doorbell, and snapshots that need the ONVIF address or sign-in, are no longer used. The page asks first. Linking the camera again keeps the events chosen for it, as long as the page is open.
- When you change the ONVIF password, the page offers to change it in the stream addresses too.

A linked camera can also have the Home app follow its manufacturer, model, serial number and firmware version (**USE THE CAMERA'S DETAILS**, below), and fill in its picture address on the Snapshots tab (**USE THE CAMERA'S ADDRESS**).

### Snapshots

A linked camera without a picture address (`stillImageSource`) takes its snapshots from the one it gives through ONVIF. At start-up, in the background, the plugin asks the camera for the picture address of the main stream's profile, and uses it once a JPEG came from it, signed in with the ONVIF user name and password; the log says so in one line. Until then, snapshots come from the video. A camera that cannot be reached is asked again after a minute, then less often; one whose address answers with something other than a JPEG is not used, and the log says why. A camera that refuses the user name or password is not asked again until Homebridge restarts, as cameras lock an account after a few refusals; for a camera whose [events](#the-cameras-own-motion-and-doorbell-events) the plugin listens to, the plugin asks only once their sign-in went through, and not at all when the camera refused it there. Only an `http://` or `https://` address at the camera's own host is used, and the ONVIF user name and password go to that host only; one that sends the request on to another host is not used either; an address the plugin cannot read as such, for example one with a backslash or a space, is not used, and the log says so. The settings page writes a picture address without the user name and password, for the plugin to sign in with the ONVIF ones. To use the video instead, turn off **Use the picture address the camera gives through ONVIF** on the Snapshots tab (`onvif.ignoreSnapshot`).

### The Camera's Details in the Home App

A linked camera whose manufacturer, model, serial number or firmware version is left empty in its settings shows in the Home app what the camera reports through ONVIF; a value set in the settings stays, and the plugin's defaults show where the camera reports nothing. The plugin reads them when it signs in to the camera's ONVIF service at start-up, for the [snapshot address](#snapshots) or the [events](#the-cameras-own-motion-and-doorbell-events), without signing in a second time, and signs in once for them alone when the camera needs neither; a camera whose events the plugin listens to is read again whenever they sign in again, such as after the camera restarts. So a firmware update shows after Homebridge restarts, or after the camera restarts for one whose events the plugin listens to. It keeps them in `camera-ffmpeg/camera-details.json` in Homebridge's storage, by camera name, ONVIF address and device ID, so that the Home app shows them from the start the next time, also while the camera cannot be reached; a camera linked to another address shows the defaults until it was read there. A camera that refuses the user name or password is not asked again until Homebridge restarts, and one that cannot be reached is asked again after a minute, then less often. The log says what the Home app shows when it first shows it, and again when the camera reports something else, such as after a firmware update.

The firmware version shows as the first version number in what the camera gives, such as `5.5.800` for `V5.5.800 build 210628`, as the Home app takes a version in that form. Text from the camera loses control characters and is cut to the 64 characters HomeKit takes.

On the **Camera** tab, the empty fields under **Shown in the Home app** show what the camera reports. **USE THE CAMERA'S DETAILS** reads the camera and empties the fields it reports, so that they follow the camera; the Home app shows the camera's values once the settings are saved and Homebridge restarts. A camera added through ONVIF before 4.5.0 has the camera's details written in its settings, where they do not change with its firmware: this button has them follow the camera. **REFRESH FROM CAMERA** lists a detail only when the settings give another value than the camera, and **APPLY CHANGES** empties it.

### The Camera's Own Motion and Doorbell Events

On the **Motion & Doorbell** tab of a linked camera, turn on the **Motion sensor** or the **Doorbell**, then **Use the camera's own detection** under **The camera's own detection (ONVIF)**. The camera's motion detection has to be turned on in its own settings.

The plugin then keeps a subscription to the camera's events open, renews it, comes back after a lost connection or a restart of the camera, and closes it when Homebridge stops. Its log says "Listening to the camera's ONVIF events." when it starts.

By default the plugin uses the camera's usual events: for motion, the motion alarm, cell motion detection, motion region detection and motion detector events; for the doorbell, one event, `RuleEngine/MyRuleDetector/Visitor`, which Choose Events shows as Doorbell pressed. A doorbell that sends something else, a person detection, or a button wired to the camera's input needs its event chosen.

#### Choose Events

**CHOOSE EVENTS…** listens to the camera and lists its events, with a **Motion** and a **Doorbell** box on each. Tick what each event should do.

![Choose Events, with a camera's events and what each one does]({{ site.baseurl }}/assets/settings-events.png)

- To find the right event, walk in front of the camera, or press its doorbell button: the event that arrives lights up, and shows when it was last seen and whether it is on or off.
- The camera's usual events are ticked already. Tick others to add them, or untick the ones that should not count. To count only people as motion, tick **Motion** on the person event and untick it on the others.
- Ticking **Motion** or **Doorbell** turns that sensor on when it was off. Taking the tick back turns it off again.
- **Show more events** lists the rest of what the camera says it can send, such as a dark picture. Events about the camera's own state, such as its processor load or a hardware fault, are only there: some cameras send them every minute, so one that counts as motion would start a recording every minute.
- **What counts now** names the events for each sensor. **Automatic** means the camera's usual events; after you change them, **USE THE USUAL EVENTS** goes back to those. With nothing ticked, the camera's events never trigger that sensor.
- When the camera reports when motion stops, the page says so and offers **USE THE CAMERA'S STOP EVENTS**; see [below](#when-motion-ends).
- **Event log** holds every event as it came, with its data and what it **Would trigger**. **All**, **Motion**, **Doorbell** and **Other** filter it; **Hide repeats** hides events that say the same again; **PAUSE** holds it still and **CLEAR** empties it. **ASK FOR CURRENT STATES** asks the camera for the state of each event, where it supports that.
- Listening stops after 5 minutes, and when the connection to Homebridge is interrupted; **LISTEN AGAIN** starts it again. **DONE** goes back to the tab.

Some cameras allow very few listeners at a time. For those the page asks first: "This camera allows one event listener at a time. Listening here may interrupt the plugin's own events for about a minute." **LISTEN ANYWAY** or **CANCEL**.

The events you tick are saved with the camera when you select SAVE, as rules in `onvif.motion.topics` and `onvif.doorbell.topics`. See the [Config Reference]({{ site.baseurl }}/configuration/#onvif-parameters).

#### When Motion Ends

HomeKit needs to hear when motion ends, and cameras differ: some report when motion stops, some send a stop a moment after every start, and some never send one. **Motion ends** sets it for each camera:

- **Automatically** (the default): motion ends 30 seconds after the last motion event, until the camera shows that it reports when motion stops. From then on, motion ends when the camera says so.
- **When the camera says it has stopped**: motion ends 10 seconds after the camera's stop event, unless motion starts again before.
- **A set time after the last motion event**: motion ends that many seconds after the last motion event, and the camera's stop events are ignored.

**Seconds after the last motion event** sets the time, 30 by default.

**Seconds after the camera's stop event** sets how long motion stays on after the camera says that it has stopped, 10 by default. Many cameras stop and start again several times while someone walks past. HomeKit ends a recording with the motion and starts the next one anew, so without the wait one visit becomes several short recordings with gaps between them. The recordings get that much longer; `0` ends motion at once.

With Automatically, a camera shows that it reports when motion stops by sending a stop event that comes at least that many seconds after the motion began. A stop that comes sooner may be one sent after every start, so it does not count. The plugin then logs "The camera reports when motion stops: motion now ends when it says so.", and keeps this in `camera-ffmpeg/onvif-events.json` in the Homebridge storage folder. The Motion & Doorbell tab says whether the plugin has found it yet, and **RESET** makes the plugin start over at the next motion. Choose Events also shows the stop events it sees, how long after each start they came, and offers **USE THE CAMERA'S STOP EVENTS**.

When several events count as motion, a stop event ends only what it is about: motion ends when the last event that started has stopped. An event that has no stop, such as a line crossing, keeps motion on for the seconds after the last motion event each time, also when the camera's stop events end the others.

Motion never stays on for more than an hour without a stop event. When it comes to that, the plugin turns motion off and logs it; with Automatically, it also goes back to ending motion a set time after the last motion event.

Clear motion after does not apply to motion from the camera's own detection.

### Talking Through the Camera

A camera whose RTSP server offers the ONVIF audio backchannel can play the Home app's microphone through its speaker. On the Sound & Microphone tab, turn on **Talk back through the camera's speaker**: for a camera linked to ONVIF, the **Camera speaker** is **ONVIF camera**, which talks over the stream address in `source` with its sign-in, or with the ONVIF sign-in when the stream address has none. **PLAY TEST TONE** checks it before you save. The config is `"talkback": { "type": "onvif" }`; see [Talking Back Through the Camera]({{ site.baseurl }}/configuration/#talking-back-through-the-camera).

Talking back over ONVIF has not yet been tested on a camera; please report how it works with yours. A camera that answers "The camera has no ONVIF audio backchannel" may still talk back by its brand's type, such as TP-Link or Hikvision.

### Troubleshooting

**No cameras answered.**

- ONVIF may be turned off in the camera's settings.
- The camera may be on another network or VLAN than the Homebridge computer: the search reaches only the networks the computer is on.
- In Docker, the search needs host networking. The page says when Homebridge runs in Docker.
- Enter the camera's address under Camera not listed? instead.

**"The camera rejected this user name or password."** Check the user name and password, and whether the camera has separate ONVIF users. Many cameras lock an account for a while after several wrong passwords.

**"The camera did not answer at …"** Check the address and the port. Some cameras answer ONVIF on a port other than 80; the camera's own settings show it.

**"This address answered, but not as an ONVIF device."** Something else answers on that port, such as the camera's web page. Check the ONVIF port in the camera's settings.

**"This device has no video service. It may be an I/O module."** The address is a device without video. Choose the camera itself.

**Motion never turns on.**

- Check that motion detection is on in the camera's own settings. Choose Events says "Still nothing after 30 seconds" when nothing arrives.
- Open Choose Events, walk in front of the camera, and tick **Motion** on the event that lights up.
- The log says "The camera offers no ONVIF events, so its own motion detection and doorbell are not used." for a camera without ONVIF events. Use MQTT, HTTP or video analysis for it.

**Motion comes every minute, day and night.** An event about the camera's own state may count as motion, such as `Monitoring/ProcessorUsage`. The Motion & Doorbell tab says so, with **STOP COUNTING IT**, and the log names it when Homebridge starts.

**The doorbell does not ring.** Open Choose Events, press the button, and tick **Doorbell** on the event that lights up. A doorbell button wired to the camera often arrives as a digital input.

**Motion stays on too long, or ends too soon.** Choose how motion ends under Motion ends, or change the seconds after the last motion event.

**"The camera refused another event subscription."** The camera allows only a few listeners at a time. Wait a minute and try again, or restart the camera.

**"Lost the camera's ONVIF events: … Trying again."** in the log. The plugin lost the connection to the camera and comes back on its own; "Listening to the camera's ONVIF events again." follows when it does.

**A recorder with several cameras.** The usual events come from every channel. To take motion from one channel only, add the channel's video source token as `source` to the rule in the config. Choose Events shows each event's source under its data.

**Warnings at start-up.** The plugin checks each camera's `onvif` block when Homebridge starts. These warnings do not stop the camera from streaming:

- "The onvif setting is not an object. ONVIF is not used for this camera."
- "onvif.address is not the camera's ONVIF address, such as http://192.168.1.21/onvif/device_service. ONVIF is not used for this camera."
- "onvif.events is on, but neither motion nor doorbell is on for this camera, so its events change nothing."
- "onvif.motion.end "…" is not one of auto, camera or timer. auto is used."
- "onvif.motion.hold "…" is not a number of seconds above 0. 30 seconds are used."
- "onvif.motion.join "…" is not a number of seconds, 0 or more. 10 seconds are used."
- "onvif.motion.topics is not a list of rules, each with a topic. The built-in rules are used.", and the same for onvif.doorbell.topics.
