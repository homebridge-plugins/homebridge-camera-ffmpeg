# Changelog

All notable changes to this project will be documented in this file. This project uses [Semantic Versioning](https://semver.org/)

## [4.5.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.4.0...v4.5.0) (2026-12-29)

### Changes in behaviour

* When the FFmpeg that comes with the plugin is not installed, and no other FFmpeg is set up, the log says so once at start-up, with why and what to do: npm 12 and later skip the install script that downloads it unless it is allowed.
* An encoded live view gets a keyframe at least every 2 seconds (`-g` at twice the frame rate) when `encoderOptions` is not set, so the picture recovers within 2 seconds after a lost packet; it could take about 8 seconds with libx264's own default. This costs a little more bitrate at the same quality. `encoderOptions` still replaces it, and `copy` keeps the camera's keyframes.
* A camera that sends no sound (`audio` off) and has no talking back offers HomeKit Opus for live view instead of AAC-ELD. It sends no sound either way, but the Homebridge UI's live view no longer starts an FFmpeg to convert AAC-ELD it never gets. The `acodec` default stays AAC-ELD.
* The warning that fetching a snapshot took 5 seconds or more is logged at most once every 5 minutes for each camera, and the others with debug. The Homebridge UI 5.31 asks for a snapshot of each camera on screen about every 15 seconds, which repeated it all day for a slow camera.
* Live video is sent in packets no larger than the MTU the viewer asks for, such as 1200 bytes for the Homebridge UI's live view and, conventionally, 1228 for the Home app over IPv6. It used 1316 bytes, or `packetSize`, whatever was asked; a smaller `packetSize` still applies. The debug log names the MTU asked for.
* With HAP-NodeJS 2.4, which Homebridge 2.6 brings, the prebuffer runs only while the camera may record: it stops while the camera is switched off in the Home app, though recording stays on there, and starts again when the camera is switched back on. That saves its FFmpeg and its connection to the camera. With older Homebridge versions it runs while recording is on, as before.
* At start-up the plugin asks the FFmpeg in use for its options (`-h long` and `-h demuxer=sdp`), once, and adapts to what an older FFmpeg lacks, as below; it never goes by the version number. A camera in HomeKit's newer form that talks back through FFmpeg is set up once FFmpeg has answered, at most 3 seconds after Homebridge finished launching, as whether it has a speaker in HomeKit depends on the answer; Homebridge goes on meanwhile, and the other cameras wait with it. A program that does not answer within 10 seconds, or by the time Homebridge stops, is killed. A `videoProcessor` that does not answer as FFmpeg is used as before.
* `runtime.json`'s `modernCameraSupported` says whether the running Homebridge has HomeKit's newer camera form, found by looking for what the form needs in its HAP-NodeJS; 4.4.0 always wrote `false`.
* A camera's motion sensor is handed to HomeKit's camera controller, which links it to HomeKit Secure Video recording; the plugin used to add it beside the controller, not linked. Recordings still start at its motion. The sensor now has Status Active, which on a camera that records follows the camera's switch in the Home app: the sensor shows as inactive while the camera is switched off. The sensor stays the same service in HomeKit, also on a camera from Homebridge's cache, so automations that use it keep working, and motion still left on from before a restart is cleared, as before. HomeKit's newer camera form needs the sensor linked this way.
* What a camera switched to HomeKit's newer camera form (Modern on the settings page, `"homekitForm": "modern"`) asks of the home: every Apple device and home hub in it must be on iOS, iPadOS, tvOS or HomePod software 27 or later, since HomeKit does not fall back to the standard form for an older one and Homebridge cannot see their versions; the Home app hides the camera's recordings from the standard form while it is in the newer one, and shows them again when it is switched back, which then hides those of the newer form; only a camera that sends H.265 takes the form, its streams passed through as they are, while one that sends H.264 stays in the standard form, since converting its video would load the computer for as long as HomeKit wants it; and the camera has a speaker in HomeKit only when it can talk back, with `returnAudioTarget` or `talkback`. The pairing, the room and the automations stay as they are.
* A live view to this machine itself, as the Homebridge UI's live view is, does not take the camera's speaker: it starts no FFmpeg for `returnAudioTarget` and does not open the speaker of `talkback`, so the Home app can still talk through the camera while the UI watches. The UI sends no sound. This applies as well to the Home app on the Mac that runs Homebridge, and to any other HomeKit app on that machine: talking back from there does not work. The log's "Starting video stream" line ends with "viewer on this machine (Homebridge UI)" for such a view, and it still counts as a viewer for `streamTopic`.
* While the HomeKit Secure Video prebuffer runs, a snapshot can come from its newest keyframe, at the size asked and with `videoFilter`, in one short FFmpeg run: no new connection to the camera, and no wait for the camera's next keyframe. The Home app's periodic snapshots, which refresh its camera tiles in the background, take such a picture when it is at most 10 seconds old, one or two of the camera's keyframe intervals; an event's snapshot, which shows what just happened, and a request without a reason, only when it is at most 3 seconds old, no older than a fetched snapshot it could already get; otherwise the request gets a fetched snapshot, as before. A request as the Homebridge UI's camera tiles send one every 15 seconds, 640x360 with no reason given, takes it when it is at most 10 seconds old, as old as a snapshot the UI keeps for itself. The camera's own snapshot, below, comes first. A camera with `stillImageSource` that FFmpeg fetches keeps taking its snapshots from there.
* Snapshots come from the camera's own snapshot first, before the prebuffer, the snapshot feed and a frame of the video. A `stillImageSource` that is a plain http or https address is the camera's own snapshot: the plugin downloads it without FFmpeg, also when the address holds a user name and password, which FFmpeg fetched until now, and signs in as the camera asks, with Digest (SHA-256 or MD5) or Basic, never before it asks and never on a redirect to another host; a redirect to the computer Homebridge runs on is refused, unless the address is on it. Once an address has asked for Digest, a later request there for Basic, which would carry the password in clear, is refused until Homebridge restarts. The body of an answer that is not the picture, such as an HTTP error, a request to sign in or a redirect, is not read: its connection is closed at once. The picture is sent as the camera gives it, at its own size, where FFmpeg scaled a copy for each size HomeKit asked for; HomeKit scales it. With `videoFilter`, one FFmpeg applies the filters and the size to the downloaded picture, where FFmpeg fetched the address itself. When it fails, the request is answered from the prebuffer's newest keyframe, the snapshot feed or a frame of `source`, where it failed until now, so a camera with `stillImageSource` and a prebuffer now gets the prebuffer's picture while its address fails. When it takes longer than 3 seconds, a picture from the prebuffer or the feed answers in its place, if one is at hand; without one the request waits for it, as before, and only after 8 seconds takes a frame of `source` if that comes first, so a camera that needs a few seconds for each picture gets no connection to its video for it. After 3 in a row that failed or that another picture answered for, it is left alone for 1 minute, then tried once, the wait doubling after each failed try up to 10 minutes; the log says when it stops being used and when it works again. An address that gave no picture since Homebridge started and answers with something other than a whole JPEG, whatever content type it gives, such as a login page, an MJPEG stream or a picture cut off before its end, or over https with a certificate Node.js does not trust, is fetched by FFmpeg from then on, as before, and the log says so once; a few bytes after the picture's end, as some cameras pad it, are taken. An address that gave a picture is never handed to FFmpeg: such an answer from it, as from a camera that restarts, counts as a failure, with the waits above, and the log warns once when it is the certificate that changed. A camera whose own snapshot answers within 4.5 seconds never starts the snapshot feed; the Homebridge UI shows no picture that takes longer than 5. `stillImageSource` in FFmpeg's form whose only input is one such address, such as `-i http://…`, as most of the settings page's list of camera models and its ONVIF route before 4.5.0 wrote it, is the camera's own snapshot too, when its other options only say how FFmpeg reads one picture: `-f mjpeg` or `-f image2`, `-analyzeduration`, `-probesize`, `-vframes 1` or `-frames:v 1`, `-r` and `-re`. The plugin downloads it the same way, signed in with the user name and password in the address only; when the address gave no picture since Homebridge started, and the camera answers but gives the plugin none, also with an HTTP status, an answer too large or still coming after 20 seconds, too many redirects or a refused user name and password, FFmpeg fetches it as written from then on until Homebridge restarts, without a request of the plugin's own first, and the log says so once. Any other option or input is fetched by FFmpeg as before.
* A camera linked to ONVIF without `stillImageSource`, as the settings page has written them since 4.4.0, takes its snapshots from the picture address it gives through ONVIF once a picture came from it, as described under Features: the plugin signs in to the camera's ONVIF service once at start-up for it, also when `onvif.events` is off, and the picture is the camera's own, at its own size. One that refuses the ONVIF user name or password is not asked again until Homebridge restarts. `onvif.ignoreSnapshot`, or the switch on the Snapshots tab, keeps the snapshots from the video as before.
* The settings page writes the snapshot address a camera gives through ONVIF as it is, without the camera's user name and password, in `stillImageSource`, when a camera is added through ONVIF and with Use the Camera's Address on the Snapshots tab: the plugin signs in with the camera's ONVIF user name and password when the camera asks, as the address is on the camera's ONVIF host, and says so there; it sends them with Digest, or with Basic over https only, and an http address that asks for Basic gets its snapshots from the video. It wrote the address with them in FFmpeg's form, `-i http://user:password@…`, which the plugin now downloads itself first, as above. A camera set up this way needs this version of the plugin or later: an older one does not sign in to the address. FFmpeg gets the sign-in in an https address when it fetches one that is not a JPEG; one over https with a certificate Node.js does not trust gets its snapshots from the video instead, as the password is not sent to a host whose certificate could not be checked. FFmpeg answers Basic as readily as Digest, so it gets the sign-in in no http address: one that asked the plugin for it gets its snapshots from the video too.
* The settings page no longer writes a camera's manufacturer, model, serial number and firmware version when it is added through ONVIF, nor with Refresh from Camera: left empty, they follow what the camera reports, as under Features. Fill from Camera, under Shown in the Home app on the Camera tab, is now Use the Camera's Details, which empties the fields the camera reports. Refresh from Camera lists a detail only when the settings give another value than the camera, and Apply Changes empties it. The empty fields show what the camera reports. A camera added through ONVIF with 4.4.0 keeps the details written then, as neither the page nor the plugin can tell them from values typed by hand; Use the Camera's Details has them follow the camera.
* PLAY TEST TONE on the Sound & Microphone tab plays a voice instead of a 2-second beep, which is easier to tell from a camera's own sounds and says whether speech is clear: "Mic check, 1, 2, 3", and "Testing, testing, 1, 2, 3" the next time.
* Choose Events… on the Motion & Doorbell tab lists each of the camera's events once, with a Motion and a Doorbell box that show what counts, in place of a Use as menu that went back to "Use as" after each choice. An event lights up when it arrives, ticking a box turns the sensor on when it was off (and off again when the tick is taken back), and unticking the last event means that no event counts, written as an empty `topics` list. The events as they came are in the Event log below. An event about the camera's own state, such as its processor load, which some cameras send every minute, is not a detection: it is listed only under Show more events, marked as such, and one that counts already gets a warning on the tab, with a button to take it out, and one in the log at start-up. SEND TO HOMEKIT is gone from there; SEND TEST MOTION and RING TEST DOORBELL on the tab do the same.
* When several of a camera's ONVIF events count as motion, a stop event ends only what it is about, the start of the same event from the same source, and motion ends when the last of them has stopped; the first stop ended it all, on a recorder also for its other channels. An event that has no stop, such as a line crossing, keeps motion on for `onvif.motion.hold` seconds each time also where the camera's stop events end motion; until now motion stayed on for an hour after one, and the camera then lost its place as one that reports stops. Choose Events shows the same under Would trigger.
* Motion from the camera's own detection ends 10 seconds after the camera's stop event, where stop events end it, and goes on when the camera starts again before: motions close together, as cameras report them while someone walks past, are one HomeKit Secure Video recording instead of several with gaps between them. Each recording gets that much longer. `onvif.motion.join`, on the Motion & Doorbell tab, sets the wait; `0` ends motion at once, as before.
* When the connection to a camera's ONVIF events fails after it had held for a minute or more, the plugin signs in again after 1 to 2 seconds instead of a minute, during which it heard no motion and no doorbell. A connection that does not hold is tried again after a minute, as before, and a camera that does not answer after 1 second, then twice as long each time up to a minute.
* HomeKit Secure Video recordings keep the frames of a camera that sends fewer than HomeKit asks for, usually 30 a second, where FFmpeg repeated them to make up the number: converting a camera's 15 frames a second takes about 16 % less CPU. FFmpeg 4.4 and later can; an older one as `videoProcessor` repeats them as before.

### Features

* The Home app shows a camera's manufacturer, model, serial number and firmware version as the camera reports them through ONVIF, for a camera linked to ONVIF whose settings leave them empty; a value in the settings stays, and the plugin's defaults show where the camera reports nothing. The plugin reads them when it signs in to the camera's ONVIF service at start-up, for its snapshot address or its events, without signing in a second time, and signs in once for them alone for a camera that needs neither, also when `onvif.events` is off and `stillImageSource` is set; a camera whose events the plugin listens to is read again whenever they sign in again, such as after the camera restarts. It keeps them in `camera-ffmpeg/camera-details.json` in Homebridge's storage, by camera name, ONVIF address and device ID, so that the Home app shows them from the start the next time, also while the camera cannot be reached. A camera that refuses the user name or password is not asked again until Homebridge restarts, and one that cannot be reached is asked again after a minute, then less often, up to every 30 minutes. The firmware version is the first version number in what the camera gives, such as `5.5.800` for `V5.5.800 build 210628`, as the Home app takes a version in that form; text from the camera loses control characters and is cut to the 64 characters HomeKit takes. The log says what the Home app shows when it first shows it, and again when the camera reports something else, such as after a firmware update. The settings page shows what the camera reports in the empty fields under Shown in the Home app.
* HomeKit's newer camera form, for iOS 27, for a camera that asks for it with `"homekitForm": "modern"` and lists its `tiers`. **Every Apple device and home hub in the home must be on version 27 or later**: HomeKit does not fall back for an older one. It needs Homebridge 2.6 or later (HAP-NodeJS 2.4), a camera that sends H.265, which is passed through as it is, and a motion sensor or a doorbell. The plugin converts no video for this form, which would load the computer for as long as a tier runs: a tier of H.264 is left out, and a camera whose tiers are all H.264 stays in the standard form, with HomeKit Secure Video as before. The camera then offers HomeKit its streams as tiers, each made by one FFmpeg while HomeKit wants it and shared by every viewer; views from away go over WebRTC; and HAP-NodeJS records HomeKit Secure Video from the tiers itself, from the prebuffer with `prebuffer`, declining every recording while `recording` is off. Snapshots come from the camera's own snapshot first, as in the standard form, then from the newest keyframe of a running tier when there is one, up to 10 seconds old for a periodic snapshot and 3 for an event's, as in the standard form; one fetched from the video comes from `subSource` when a tier of it is at least the size asked and the camera has no `videoFilter`, written for `source`'s picture, and from `source` otherwise; and one from the camera that takes longer than 4.5 seconds is answered with the last picture sent at that size, up to 30 seconds old. Talking back goes through `returnAudioTarget` or `talkback`, as in the standard form, from the Home app at home and from away, and from a web page that shows the camera with Homebridge in insecure mode: one viewer at a time, the first who talks, until that viewer leaves or has been quiet for 2 seconds while another talks; the voice reaches `returnAudioTarget` as Opus at 48 kHz, so its output needs its own `-ar`. Without either, the camera has no speaker in HomeKit, nor with an FFmpeg older than 5.0 as `videoProcessor`, which could not take the voice on this computer alone; the log says so. The plugin hands the voice to FFmpeg on this computer encrypted, as SRTP with a key drawn for each viewer who talks, so that FFmpeg plays nothing another program sends to its port. The start-up log names each tier: its stream, size, use, frame rate and bitrate, and warns that `videoFilter`, unless it is `none`, applies to snapshots only, or nowhere when it has GPU filters, which snapshots leave out. A camera that cannot take the form stays in the standard one, with why in the log: an older Homebridge, a camera that sends H.264, no tier the plugin can make, no motion sensor or doorbell, or a camera HAP-NodeJS refuses. Changing form keeps the accessory, its motion sensor and doorbell, and the automations on them; clips recorded in one form are hidden in the other.
* The settings page offers HomeKit's newer camera form on the Recording tab, under HomeKit camera type, when the running plugin has said in `runtime.json` that its Homebridge has the form: each camera is Standard, which works with every Apple device and stays the default, or Modern (HomeKit Secure Video 3). Modern lists what it needs, each checked where the page can see it: HAP-NodeJS 2.4.0, Node.js 22.20, H.265 from the camera, with a row and a CHECK button for each stream, Opus from the FFmpeg in use, every Apple device and home hub on iOS 27 or tvOS 27, which Homebridge cannot see, a motion sensor or doorbell, and, for a camera with `videoFilter` other than `none`, that live view and recordings need no video filter, as Modern applies it to snapshots only, or nowhere when it has GPU filters. Choosing Modern asks first, saying that the Home app hides the camera's recordings while it is Modern, that every Apple device must be on iOS 27, that a camera's video filters apply to snapshots only, so what they crop or mask is seen in live view and recordings, and that the camera stays paired with its room and automations; it then writes `homekitForm` and the tiers, each H.265 stream with the size, frame rate and bitrate the preview found, as found. A camera whose streams the preview found to be H.264 alone is not offered Modern, with why. For a camera in Modern, the tab lists its tiers and says why it would stay standard, which tier states more than Apple's highest bitrate for its size, with the advice to lower the camera's, whether an Apple Watch away from home can play the lowest tier, and how the camera talks back. A preview never changes the tiers; USE THE CHECKED STREAMS, offered when a stream checked differs from its tier by more than the bitrate moving with the picture, writes them again, and keeps the tier of a stream not checked. The camera's title shows Modern, and the Video tab says that its settings apply only in the standard form. In English and Traditional Chinese.
* The preview's Camera stream only has a Stream choice, the main stream or the small one, for a camera with `subSource`, and measures the bitrate of a stream it passes through, since a camera's stream from RTSP does not say it. For a camera in Modern, What HomeKit gets shows the camera's own H.265 as well, main or small, as nothing is converted.
* A snapshot feed for the Homebridge UI's camera tiles. When snapshot requests as the Homebridge UI 5.31 sends them keep coming, 640x360 with no reason given, about every 15 seconds for each camera on screen, or one of them takes 3 seconds or more, 4.5 for the camera's own snapshot, the plugin keeps one FFmpeg connected to the camera that decodes only its keyframes, on one thread, from `subSource` when it is set, and answers each such request of the size it was started for at once with the newest, when it is at most 10 seconds old. A camera whose snapshots took longer than the 5 seconds the UI waits now shows a picture there. The feed stops 45 seconds after the last such request, and when Homebridge shuts down. After a failure it restarts, waiting longer each time, and snapshots are fetched as before in the meantime. It reads `stillImageSource` when that is video, and the camera's video while the camera's own snapshot address fails; it does not run for a `stillImageSource` that FFmpeg fetches as an image, nor while the camera's own snapshot answers in time, or the prebuffer. With an FFmpeg older than 5.1 as `videoProcessor`, which has no `-fps_mode`, it uses `-vsync passthrough` in its place, and the log says so once at start-up. Every other request, the Home app's included, gets a picture from it only when it is of the size asked and, but for the Home app's periodic snapshots, which take one up to 10 seconds old, at most 3 seconds old: the Home app gives no reason for a camera that does not record, so the size tells the UI's requests apart.
* A camera linked to ONVIF without `stillImageSource` takes its snapshots from the picture address it gives through ONVIF. At start-up, in the background, the plugin asks the camera for the address of the profile in `onvif.profile`, or of its main stream, at the host the camera was reached at, and uses it once a JPEG came from it, signed in with the camera's ONVIF user name and password; the log says so in one line, without them. Snapshots come from the video until then, as before. A camera that cannot be reached, or whose picture could not be fetched, is asked again after 1 minute, then twice as long each time up to 30 minutes; one that gives no address is not asked again. A camera that also sends its ONVIF events to the plugin is asked once its event subscription has signed in, so that it is not signed in to twice at once, and not at all, until Homebridge restarts, when it refused the user name or password there, so that a wrong password is not tried twice: the log says so once. An address that answers with something other than a JPEG, or over https with a certificate Node.js does not trust, is not used, and the log says so once. Only an http or https address that every reader takes for the camera's own host is used, and the sign-in goes to that host only: one with a backslash, a space or a control character, or one that cannot be read, is not used, nor asked for again, and neither the settings page nor the plugin passes it on as it came. `onvif.ignoreSnapshot` turns this off for a camera.
* The Snapshots tab says where the camera's snapshots come from: its own picture address, downloaded by the plugin and signed in to as the camera asks, the picture address it gives through ONVIF, a frame of the video, or an FFmpeg input; FFmpeg's form of a picture address, such as `-i http://…`, it describes as downloaded by the plugin first, and FFmpeg when the camera gives the plugin no picture there. For a camera linked to ONVIF without a picture address, a switch turns the one it gives through ONVIF off (`onvif.ignoreSnapshot`). Test Snapshot fetches the picture as the plugin does: it signs in with the camera's ONVIF user name and password where the plugin would, takes the picture address the camera gives through ONVIF, and says how it signed in, and why it used FFmpeg or a frame of the video instead. In English and Traditional Chinese.
* Plugin Settings names the H.265 encoders of the FFmpeg in use, beside its sound encoders and graphics chips: VideoToolbox, VAAPI or Quick Sync, then libx265 in software, or that it has none. This says what the FFmpeg can do; the plugin converts no video to H.265, and HomeKit's newer camera form takes a camera's own. `hevc_v4l2m2m` is not named: FFmpeg's Linux builds include it, but no Raspberry Pi encodes H.265 with it.
* HomeKit Secure Video recordings of the camera's own video, without converting it, for a camera that asks for it with Record the Camera's Own Video on the Recording tab (`recordingCopy`). A recording then takes a small part of the CPU: 0.1 to 0.2 seconds for 15 seconds of 1080p on an Apple silicon Mac, where converting takes 4.8. The video has to be H.264 in Baseline, Main or High profile, no larger than the size the home hub selects, up to 1920x1080, with a keyframe at least every 4 seconds; the plugin reads that before it sends anything, records a camera that does not fit converted, as before, and the log says why. A camera with a `videoFilter` that applies to recordings is recorded converted, so that a crop or a mask is never left out. It has not been tried with a home hub yet, so it is off by default.
* Status, on the Camera tab: how the camera has been doing since Homebridge started. It says where the Home app's snapshots come from, or since when it has had none, when motion and the doorbell last came, whether the camera's ONVIF events arrive and how often they were lost, and how many recordings gave video or stayed empty. For a camera whose video keeps arriving with parts missing over UDP it offers TCP. The running plugin writes this to `status.json` in its `camera-ffmpeg` folder in the Homebridge storage: kinds, counts and times only, no address and no password, at most every 15 seconds, and removes it when Homebridge stops.
* The settings page lists a camera's settings that need a look, in one line under the camera's name: what the plugin warns about in the log at start-up, still pictures set to the video's own address, limits on video that is passed through or forced without a limit, video analysis beside the camera's own events, and a firmware version that no longer follows the camera. Each has a button to its tab, and one that takes the setting out where the plugin does the same without it. The camera list marks such cameras.
* Adding a camera through ONVIF whose stream is H.264 offers to pass its video through, the lightest choice; it is off until it is ticked, so a camera added without it is written as before.
* Where the settings page says that something is missing on another tab or in Plugin Settings, such as the smaller stream or the MQTT broker, a button goes there. For a camera linked to ONVIF, Use the Camera's Small Stream fills in the small stream's address.

### New config keys

* `motion.join`, in `onvif`: the seconds motion stays on after the camera's stop event, `10` by default, as above.
* `ignoreSnapshot`, in `onvif`: `true` leaves out the picture address a camera linked to ONVIF gives, for a camera whose picture there is wrong; snapshots then come from the video, as before 4.5.0. Off by default, and of no use with `stillImageSource`, which always comes first.
* `homekitForm`, for each camera: `legacy`, the standard form, as before and when the key is absent, or `modern`, HomeKit's newer camera form for iOS 27. Only these two; any other value is the standard form.
* `tiers`, in `videoConfig`: the tiers a camera in HomeKit's newer form offers, each with `stream` (`source` or `subSource`), `codec` (`hevc`; a tier of `h264` is left out), the stream's own `width`, `height` and `fps`, `bitrate` and, optionally, `peakBitrate`, `use` (`view`, `record` or `both`) and `keepRunning`. Up to three. The settings page writes them on the Recording tab from what its preview finds in the camera's streams, and the classic form shows them under HomeKit Camera Type, with Keep Running once a tier has a stream, so that a save there gives no camera an empty tier.
* `recordingCopy`, in `videoConfig`: `true` records the camera's own H.264 without converting it, as above; `false` by default.

### Bug Fixes

* the Recording tab counts the camera's own detection (ONVIF) as a trigger; it said that a trigger was missing for a camera whose motion comes from its ONVIF events alone
* no FFmpeg outlives Homebridge or the plugin's child bridge: one still running when the process exits, such as one that was still connecting to the camera when it was asked to stop, is killed
* with HAP-NodeJS 2.4, which Homebridge 2.6 brings, turning off Record Audio in the Home app during a HomeKit Secure Video recording leaves the camera's sound out of the rest of that recording, as HomeKit expects: the plugin replaces the sound in each fragment from then on with silence, so the clip keeps its sound track and FFmpeg keeps running. The camera's sound stayed in until the recording ended. A recording whose sound cannot be replaced ends there instead. Turning Record Audio back on applies from the next recording. Older Homebridge versions do not say when the switch changes during a recording.
* a camera's snapshots start at most two FFmpegs at once to filter, resize or decode a picture the plugin already has, and make each picture in at most four sizes: a request for yet another size gets the nearest of those, at least its size where there is one, as HomeKit scales a picture anyway. Requests for many sizes at once, which HomeKit lets through whatever the size, started one FFmpeg for each. In HomeKit's newer form, the last picture sent, which answers a snapshot that comes too late, is kept for the four sizes asked most recently, where it was kept for every size ever asked; and a snapshot whose hub stopped waiting is answered at once, its fetch from the camera stopped when no other request waits on it.
* "Stopped video stream." is logged once per live view; HomeKit stops a live view again after it has already ended, such as when FFmpeg failed at the start, which logged it a second time
* live view leaves out empty entries in `videoFilter`, such as from a trailing or double comma or an empty value, as snapshots and recordings already did; FFmpeg refused the empty filter, so the live view did not start ([#1578](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1578))
* live view, snapshots and recordings also leave out `videoFilter` entries that hold only spaces, and take `none` with spaces around it, as in `hflip, none`, however often it is written; FFmpeg refused both. Every other filter is passed on as written, spaces included, which FFmpeg ignores
* a camera whose answer to an ONVIF request is cut off in the middle, such as when it restarts or its network drops while it answers, no longer leaves the plugin waiting for good: the plugin heard no more motion and no doorbell from it until Homebridge restarted, and logged nothing. It now signs in again, as after any lost connection. An answer made to keep Homebridge busy, which stopped everything else in it for seconds to minutes, is refused, and the most that is read of an answer is 2 MB, from 4
* a camera's ONVIF events work when the camera names another host for them than the one it was reached at, as one behind NAT or one that does not know its own address does; and the plugin's signed requests for them go to that camera only, whatever host its answer names
* a camera that answers each request for its ONVIF events at once, again and again, no longer keeps Homebridge busy: after ten such answers in a row the plugin asks once a second, until one takes longer
* a message in the log stays on one line, without control characters, so that what a camera sends, such as the names of its events, cannot write lines of its own; and `camera-details.json` leaves out a user name and password typed into the camera's ONVIF address
* FFmpeg motion detection starts again when it gets no picture from the camera for 30 seconds, longer for a camera whose keyframes are far apart, and the log says so: a camera that stopped sending without closing the connection ended it with no line in the log
* a recording that starts just after the last one no longer comes out empty: some cameras refuse a new connection while the old one is still closing, and the plugin killed the last recording's FFmpeg before it could say goodbye to the camera. It now gets up to a second to leave, and a recording that still gets no video asks the camera once more, a second later
* a camera whose video keeps arriving with parts missing, as over a network that loses packets, gets one line in the log after the third such recording or live view when its RTSP stream comes over UDP: it says to choose TCP, which sends lost packets again
* Plugin Settings offers a name for a child bridge that has none: Homebridge then names it after the plugin's package, which starts with an @, and warned in the log at each start that the Home app may not take it
* opening the classic form from the settings page no longer changes the config by itself: the form rewrites the config as soon as it opens, with a value for every switch and without the settings the schema does not have, such as the ONVIF events chosen, and SAVE wrote all of it. Only what is changed in the form is taken now, once it is closed
* the settings page keeps what is typed: the parts of a stream address before its host is entered, the form for a new camera while another part of the page is open, and the switch for the smaller stream until its path is entered; and a choice made again, such as the picture address after a frame from the video, has the value it had
* text that keeps SAVE off is always in sight and named, as in "Front Door, Highest frame rate"; a choice that took its field away left SAVE off with nothing to correct
* emptying the ONVIF address on the settings page no longer unlinks the camera without asking; only Unlink does, and a camera linked again at the same address keeps its events and how motion ends
* Refresh from Camera also offers the camera's new picture address when the settings have one; after the camera's IP address changed, it stayed at the old one and every snapshot came from the video
* the preview and the view of a camera's events end, and say why, when the settings page loses its server; they stayed on Live and Listening
* the settings page says which settings do nothing because of another one: turning the picture and forcing limits while the video is passed through, the doorbell on motion without a doorbell, and triggers without a sensor; it shows switches written as text, such as `"motion": "true"`, as the plugin reads them; and 1 second can be entered for Clear motion after
* a motion sensor or doorbell switched on with text, such as `"motion": "true"`, takes the camera's ONVIF events; it was in HomeKit, but the plugin did not listen for them
* the settings page shows AAC-ELD and Opus for a sound format the plugin does not know, where it showed no choice, and no longer says that FFmpeg options without an input work as before
* on a phone, a camera's settings start on the settings page's first screen, and no line runs out of it
* while the settings page listens to a camera's events, it no longer writes a line into the Homebridge log every 5 seconds
* the settings page says to open the settings again when the Homebridge UI no longer serves its files, 30 minutes after it last asked for one; names the child bridge's settings as the Homebridge UI does; and is clearer in Traditional Chinese

### Documentation

* troubleshooting explains the start-up line about the FFmpeg that comes with the plugin, and how to install it with npm 12
* the settings page guide describes HomeKit Camera Type on the Recording tab, what each item of its list checks, what switching asks and writes, and the preview's Stream choice
* a Requirements page: what each feature needs of Homebridge and its HAP-NodeJS, Node.js, FFmpeg, the Homebridge UI and the Apple devices, what happens without it, and the versions 4.5.0 was checked with
* troubleshooting says when the FFmpeg that takes a viewer's voice stops in the standard form: about 20 seconds after it starts if HomeKit has sent no sound yet, and about 10 seconds after the last sound, FFmpeg's own default; talking back then stays off until the next live view
* "Watching in the Homebridge UI", in the Config Reference and linked from the README: what the UI's camera tiles and live view need (Homebridge UI 5.31 or later, insecure mode, the UI's camera setting), what they cost (the snapshot feed, one FFmpeg and one `maxStreams` for each live view, `vcodec: copy` as the cheap way), that a viewer there does not take the camera's speaker, and that a tab in the background keeps streaming

### Package

* `package.json` declares `"allowScripts": { "ffmpeg-for-homebridge": true }`, for the script that downloads the plugin's FFmpeg. npm 12 and later read `allowScripts` only from the `package.json` at the top of an install, and skip the script otherwise. The Homebridge UI 5.30.2 and later reads the plugin's own from the npm registry and allows the script on a global install; on an install into the storage folder it names the script in a warning, and the folder's `package.json` needs the entry. npm 10 runs the script as before, and npm 11 runs it with a warning

## [4.4.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.3.0...v4.4.0) (2026-12-20)

The plugin has a new settings page. Find cameras on your network with ONVIF, by their brand and model, or by their address, and watch what HomeKit will get before you save. A camera linked to ONVIF can trigger the motion sensor and the doorbell from its own detection.

There are no breaking changes: the plugin reads the same config as 4.3.0, a camera without the new keys works as before, and the settings page writes the config in the same form.

Checked with Homebridge 2.5.1 and Homebridge UI 5.30.2, on Node.js 22.12 or later, 24 and 26.

### Changes in behaviour

* The plugin's settings page is now a camera editor and is what the Homebridge UI shows by default. The classic form opens from Help on Plugin Settings, and the page follows what is changed there.
* The settings page no longer has the table of cached accessories.
* Once Homebridge has started, the plugin asks its FFmpeg for its version and encoders and writes them, with the versions of the plugin and Homebridge, to `camera-ffmpeg/runtime.json` in the Homebridge storage folder, for the settings page. It also notes there, in `camera-ffmpeg/onvif-events.json`, which cameras have shown that they report when their own detected motion stops.
* A camera whose `source` is not text is left out of HomeKit with the usual log line, as a camera without a source is, instead of failing with a TypeError.
* When the FFmpeg for talking back (`returnAudioTarget`) stops or fails during a live view, the video goes on, and the log says so; it used to end the live view.
* The Sub Stream Source title in the classic form no longer limits it to motion detection.

### New config keys

* `onvif`, for each camera: `address`, `username`, `password`, `deviceId`, `profile`, `subProfile`, `events`, `motion` (`topics`, `end`, `hold`) and `doorbell` (`topics`). The settings page writes it when a camera is added or linked through ONVIF. The plugin still streams from `source`, uses the block only for the camera's own events, and warns at start-up about a block it cannot use. Saving in the classic form may add `"onvif": { "events": false }` to a camera; the plugin reads a block without an address as no link.
* `template`, for each camera: the camera model the settings page set the camera up from. The Camera tab shows it; the plugin does not read it.
* `talkback`, in `videoConfig`: `type` (`onvif`, `tplink`, `tplink-streamd` or `hikvision`), and `host`, `port`, `username`, `password`, `channel` and `https` for a speaker that is not where `source` says. When `returnAudioTarget` is also set, the plugin uses `returnAudioTarget` and says once at start-up that `talkback` is ignored. Saving in the classic form may add `"talkback": { "https": false }`; a block without a type is off.

### Features

#### Adding a camera

* a search of the local network with ONVIF, or a check of a typed address; sign-in with WS-UsernameToken or HTTP Digest on the camera's own clock, with a notice when the clock is more than five minutes off; the main and small streams chosen from the camera's profiles with H.264 preselected; a preview before the camera is added; the camera gets a normal FFmpeg source and an `onvif` block
* a search of 154 camera models and brand address patterns from the configurations users shared, which fills in the stream and snapshot addresses from the camera's address, user name, password and channel, offers the model's other address patterns when the preview fails, and keeps the model in `template`; a camera found with ONVIF takes from its model only what ONVIF does not give
* adding a camera by entering its address, with a preview before it is added; on a fresh install this also makes the plugin's config block

#### The preview

* a preview of what HomeKit gets, or of the camera's own stream, started only with START PREVIEW, with its figures, sound level and FFmpeg's output when it fails; the figures say how long a picture takes from its arrival to the screen
* the preview plays in the browser's own decoder (Hardware decoder) over HTTPS, and in a decoder that runs in the page (Browser decoder) over plain HTTP; a camera's H.265 video, when it is passed through, plays with the browser's own decoder where it has one for H.265, otherwise with the decoder in the page, which decodes H.265 as well as H.264
* the preview plays in the browser's own video player (Built-in player) once the Homebridge UI lets a page play media from `blob:` (`media-src blob:` in its content policy); the page checks each time it opens, so this needs no new release of the plugin, and until then the preview plays as before
* a Compatibility view, pictures that Homebridge makes ten times a second with the sound beside them, used only when no decoder loads in the browser or the device is too slow to decode; a notice above the picture says which, and the figures stay those of the real encoder
* Test Snapshot, with the time it took, the size and how the picture was fetched

#### Editing a camera

* an editor for each camera in seven tabs: Camera, Video, Sound & Microphone, Motion & Doorbell, Recording, Snapshots and Advanced; each control writes its own keys only, a control at its default writes no key, and a value put back gives the key back as it was loaded
* stream addresses as fields (protocol, host, port, path, user name, password and how to connect), as a pasted URL, or as FFmpeg options; options the page cannot show as fields are kept as written, with the reason
* a camera's link to ONVIF on its Camera tab: Link to ONVIF…, the profiles, Refresh from Camera (which lists what differs before changing anything), Unlink, and an offer to update the stream addresses when the ONVIF password changes
* a camera list that reads the config without connecting to any camera, and says which cameras need attention
* deleting a camera with UNDO until SAVE, and REVERT for one camera
* unsaved changes listed above the cameras, with what keeps SAVE off, and offered again when the page is opened after closing without saving

#### Talking back through the camera

* talking back through the speaker of an ONVIF, TP-Link or Hikvision camera with the settings alone, with no FFmpeg output options or script (`talkback`): the plugin opens the speaker itself when a live view starts, without holding up the video, signs in as the stream address does, and lets the speaker go when the live view ends or Homebridge stops; one viewer talks at a time, and a failure gets one line in the log while the video goes on
* the TP-Link types, MULTITRANS and the older firmware's port 8800, and Hikvision's two-way audio are tested on cameras; the ONVIF audio backchannel is not yet tested on a camera, and reports are welcome; talking back stays marked Experimental
* Camera speaker on the Sound & Microphone tab, with a line that says where the plugin talks and whose sign-in it uses, another address or sign-in for a stream that comes through a recorder or a relay, and a button that turns a speaker output made for a script into the built-in type

#### Motion and doorbell from the camera

* motion and the doorbell from the camera's own detection (`onvif.events`): the plugin keeps an ONVIF pull point open on the camera, renews it, comes back after a lost connection or a restart of the camera, and closes it when Homebridge stops; the camera's usual motion and doorbell events are used unless others are picked
* motion from the camera's own detection ends a set time after the last motion event (30 seconds by default) until the camera shows that it reports when motion stops; from then on it ends when the camera says so, and after an hour without a stop event it ends anyway (`onvif.motion.end`, `onvif.motion.hold`); RESET on the Motion & Doorbell tab starts over
* Choose Events… on the Motion & Doorbell tab: what the camera sends, live, with what each event would do, how long after a start the camera reports the stop, and any event picked as the motion or doorbell trigger

#### Plugin Settings and tests

* Plugin Settings for the plugin as a whole: Events over HTTP with its port, Only from this computer and a token made with GENERATE, the MQTT broker with TEST CONNECTION, a different FFmpeg with its version and encoders, which bridge the plugin runs on, and Help; a setting that is cleared leaves the config
* SEND TEST MOTION and RING TEST DOORBELL on the Motion & Doorbell tab, and SEND TO HOMEKIT beside each trigger in Choose Events…, which send the event to the running plugin through its HTTP server on this computer, or its MQTT broker, as the saved config sets them up
* PLAY TEST TONE on the Sound & Microphone tab, a 2-second beep through the camera speaker or the speaker output, which says why when the camera refuses it
* Share a Working Configuration under Help, which writes a camera's settings as a page to post to the tested configurations, with USERNAME, PASSWORD and CAMERA-IP in place of yours

#### Everyone

* the settings page in Traditional Chinese when the Homebridge UI is set to 繁體中文 (zh-TW); every other language shows it in English
* the settings page takes the Homebridge UI theme's colour for check boxes, radio buttons, switches and focus rings, which showed Bootstrap's blue, and text in that colour reads at 4.5:1 on all 13 themes in light and dark mode
* keyboard and screen readers: a question asked in place takes focus and gives it back, copy results are announced, nothing moves when the system asks for less motion, and a camera that needs attention is marked by a sign rather than by colour alone
* a phone layout: 44 px controls, larger switches, and chips and tabs that scroll sideways
* the project's new logo on a fresh install and under Help, with the version installed

### Documentation

* a README about setting up a camera, with screenshots of the settings page; new pages on the docs site for the settings page, ONVIF and every config key; the tested configurations explain the model search and how to share; troubleshooting lists the settings page's notices

### Package

* the plugin depends on [onvif](https://www.npmjs.com/package/onvif) 1.1.1 (MIT, no dependencies of its own)
* the package carries the preview's decoder, a WebAssembly build of libav.js with FFmpeg's H.264, H.265 and AAC decoders and Opus (LGPL-2.1 and BSD), which the browser fetches only when a preview starts; THIRD-PARTY.md lists its licences and how it is built
* `package.json` names the licence as Apache-2.0, as the LICENSE file always has; it said ISC

## [4.3.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.2.0...v4.3.0) (2026-12-18)

### Changes in behaviour

* HomeKit Secure Video recordings carry the camera's audio only when `audio` is on for the camera and Record Audio is on in the Home app; otherwise the audio track is silent.
* The prebuffer runs only while recording is on in the Home app.
* Recordings use the x264 ultrafast preset, which produces the Constrained Baseline profile, at the size HomeKit asks for, and `videoFilter` applies to them.
* The HTTP automation server answers GET and POST only.
* `@homebridge/camera-utils` is no longer a dependency; the plugin uses `ffmpeg-for-homebridge` directly.

### Features

* publish to MQTT while the camera streams to HomeKit, with the new `streamTopic` setting ([3ee82d5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/3ee82d5a6b5d4919ea935a61256239a10c8fcdee)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)
* use a JPEG posted with an HTTP motion or doorbell event as the snapshot ([2defbd7](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/2defbd79c770c60ccc566d1896d1f6ca110f7b7b)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)
* `acodec` setting, to send live audio as Opus with FFmpeg builds that have no libfdk_aac ([270da4b](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/270da4bab9bffd2d67dd0e28639664b5dfdcebcf)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)
* VAAPI and QSV hardware encoding for live video ([3cb0510](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/3cb0510bff98963267c7ac864fed894b88c87ecf)), in [#1566](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1566)
* match MQTT messages with patterns ([bd9243c](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/bd9243ccc864cdceadcb8de1d0a8d5e5624dd652), [a0fe575](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/a0fe5754a3cf28b83317f6ae82ee121c4aa9ffb6)), in [#1371](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1371) by @tjmehta
* FFmpeg-based motion detection, for cameras that cannot send their own motion events ([3756628](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/3756628412363473f578c194d40389eae08ca357), [d0b3cd3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/d0b3cd356355bd0ca7efc247e18be61faab166f7), [c7e98f5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/c7e98f58c05d2bd3831e92a0750c1ccb056614c1), [0d16fd3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/0d16fd3873e5f459e00f982d416e2798dfef5ba7), [cfd15dc](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/cfd15dcf93c3080a2ade6ce56c09b4346503ed4d)), in [#1536](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1536) by @italomoraes
* fetch `http://` and `https://` snapshot sources directly, without FFmpeg ([761b90c](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/761b90c529d9619f3979c3c1c509d4096b20f4dc), [ad51954](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/ad519545172189144402ca2e7368a84cb30c9278), [c9533c2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/c9533c2f5c4e1be632d93293c751de16b5c86ee2)), in [#1535](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1535) by @italomoraes
* optional token for the HTTP automation server ([c7a4382](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/c7a4382a1151b52a9885469b63db7e7e1da35320)), in [#1564](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1564)
* show FFmpeg's error messages when a live view fails, without debug ([7cff897](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/7cff8978fec12e930ef9743cf116a7eeb1b981ba), [4a02436](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/4a02436e44de5cc6148308005bf97df1629d2525)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568), [#1569](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1569)
* HomeKit Secure Video settings in their own section, and a warning when nothing can trigger a recording ([027eee5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/027eee54143efbbadb26f4e2714b6e8225d78e47)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)

### Bug Fixes

* restart the prebuffer instead of stopping Homebridge when the camera stream ends ([e04222d](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/e04222d856daefab5aec5cffb6c884c583bfb94b)), in [#1564](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1564)
* leave the camera's audio out of recordings unless audio is enabled ([4ed0838](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/4ed08380fc7c834b7ae9cecb0de97664055affe0)), in [#1564](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1564)
* snapshot time limits, stream address check and FFmpeg exits ([6606896](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/6606896d7067ed5687d823209ee6c2c5777c80b1)), in [#1564](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1564)
* hide stream keys and more password parameters in the log ([7ccafb1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/7ccafb104262684c84319ace8e921aea81918e92)), in [#1564](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1564)
* apply `videoFilter` to HomeKit Secure Video recordings ([32aefec](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/32aefec8009a0246b1ded343f4a9b1d8b56a4dff)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* forget live view sessions that HomeKit prepared but never started ([b0fd137](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/b0fd137363861086b21b8e151625a6f42b2142ec)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* close the MQTT connection and the HTTP server at shutdown ([88556c7](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/88556c7951bf010c0f2b5ebb29b3bfa3353754b7)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* keep the camera source first on FFmpeg's command line, for `videoProcessor` scripts that read their first argument ([fec2c4b](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/fec2c4be223952b35ecfe19290d8009cd5a66659)), in [#1569](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1569)
* silence recordings from a `videoProcessor` script when audio is off ([c8347f3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/c8347f3f07332844ed8e05903ff7af139685d5a1)), in [#1569](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1569)
* warn about an `acodec` value HomeKit cannot take ([0e13832](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/0e13832e6cd10a098e26c894c4581b77f1d328e5)), in [#1569](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1569)

### Performance

* encode HomeKit Secure Video recordings with less CPU ([7cef6af](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/7cef6afd72e7ced44f5855d12ee658f9af151066)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* run the prebuffer only while recording is on, keep only as much as a recording can use, and leave audio out of it when audio is off ([159efbe](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/159efbee4828df8e67f31c217b73f62befb9a057), [6ca1b4f](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/6ca1b4f9e1d7384af612c538aaf240c68bf35d7a), [2375e98](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/2375e98cf83e3d2f2212b682c8164937af85eddc)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* spend less on each snapshot ([61ce66f](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/61ce66fa0ee40078414a66cd811e2718128cb9ed)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* load less at startup ([0fe1a99](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/0fe1a99f221d9ba3ec9453387065c9363c44ffdd)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)

### Refactoring

* start every FFmpeg through one runner, and pass the prebuffer's video through pipes instead of TCP ports ([c100448](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/c100448a2010a614de3f00f65bdf65a3514c462f), [6bf6aa4](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/6bf6aa4665448bee8fe7356c747353d14d75a1a8)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567)
* build the FFmpeg commands as argument lists, with tests that record every command ([e2def7c](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/e2def7c631f5a630e8123166dc40c2f24030bd8d), [d4dc37b](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/d4dc37b31ac890702cf770b0d031b8df6310d4c3), [87b4659](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/87b46591898908e9b629437c480c5f22482633ef)), in [#1567](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1567), [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)

### Documentation

* a troubleshooting page, audio from a USB microphone, Hikvision motion events, and the scoped package in the install instructions ([4d5ed43](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/4d5ed435f8e90f5fb4df082bf2063672373365ce), [ee7246e](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/ee7246ea46e90f1d97cd53eaea5b9bc76e166f39), [270da4b](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/270da4bab9bffd2d67dd0e28639664b5dfdcebcf)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)
* drop settings the plugin no longer reads from the camera examples ([ad14956](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/ad149567053e59595483d1542a845b0a254824d3)), in [#1568](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1568)

### Build

* leave the compiled tests out of the package ([22646a5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/22646a5f1e7c31758f0db07c57deac39dabe5926)), in [#1569](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1569)

## [4.2.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.1.0...v4.2.0) (2026-12-16)

### Features

* support Node.js 26 and update dependencies ([6ffb5db](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/6ffb5db2f1f4ee0c05ac5126c71981b63f415979)), in [#1556](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1556)

### Bug Fixes

* fix a memory leak in HKSV recording by cleaning up before each yield ([d94b53f](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/d94b53f6a27f5abdc520b33d3f684eea7429a95e)), in [#1550](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1550)
* keep HKSV recording cleanup from crashing on a null process ([5db54f1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/5db54f139ea36c357133a0fffe6e5dbf115959a0)), in [#1556](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1556)
* give each camera its own prebuffer session ([7eed510](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/7eed510aa770c4f2eafabf36a55b1741edf59dc6)), in [#1556](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1556)
* harden the HTTP automation server and local video sockets ([17570e3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/17570e37c33277183d77360c7610637fbd5af4f5)), in [#1556](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1556)
* stop logging the prebuffer FFmpeg command, which held the camera credentials ([64c86db](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/64c86db13b593d2c321b58c2eada505fc9460a0f)), in [#1562](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1562)
* hide camera passwords in the log ([cc4b3c3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/cc4b3c3b5d366fdb801933348ea59b2ff31068e0)), in [#1562](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1562)
* stop live streams when Homebridge shuts down ([3b5fce7](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/3b5fce77820d35e674082c7a2e304a64787e8f9f)), in [#1562](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1562)
* tell HomeKit when an HKSV recording ends on its own ([7bd9b88](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/7bd9b885d059d9422ec4a526cf2c66f8bf4a5739)), in [#1562](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1562)
* name HKSV close reasons as HAP defines them ([cde81b8](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/cde81b85dbc5548219f7365801cd6d0845e94944)), in [#1562](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1562)

## [4.1.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v4.1.0) (2025-09-18)

## What's Changed
* Update Workflow by @Donavan Becker in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/5712800
* update dependencies by @Donavan Becker in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/1c3eeec
* Update Workflow by @Donavan Becker in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/commit/76139d0
* Fix camera streaming timeout issue causing premature stream termination  by @Copilot in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1515
* Fix HKSV recording stream closure with prebuffer integration and H.264 optimization  by @Copilot in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1511
* Add tested configuration management to copilot instructions  by @Copilot in https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/pull/1513

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.0.1...v4.1.0

## [4.0.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v4.0.1) (2025-03-04)

### What's Changes
- Housekeeping and updated dependencies.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v4.0.0...v4.0.1

## [4.0.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v4.0.0) (2025-01-26)

### What's Changes
#### Breaking Changes
- *Alpha*: Added support for HKSV
- Now Supporting Node v20 ot v22
- In this version we force all cameras to be `unbridged`
  - If you do not unbridge your cameras before upgrading your cameras, you will loose functionality.
  - To unbridge in previous version go into the camera config and check the ubridged checkbox.
  - the unbridge config has been removed in this version since all cameras are unbridged.

#### Other Changes
- Move plugin over to scoped plugin

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.1.4...v4.0.0

## [3.1.4](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.1.4) (2021-12-28)

### What's Changes
- *Fix*: Pinned mqtt to 2.3.8 to avoid "Maximum call stack size exceeded" error.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.1.3...v3.1.4

## [3.1.3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.1.3) (2021-08-24)

### What's Changes
- Errors from FFmpeg are once again hidden when not in debug mode. This will be tweaked in the future.
- An attempt will now be made to gracefully shut down FFmpeg before force killing it.
- *Fix*: Port selection should now correctly grab an open UDP port.
- *Fix*: When using motionDoorbell, the doorbell is now only rung when the motion cooldown has run.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.1.2...v3.1.3

## [3.1.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.1.2) (2021-03-05)

### What's Changes
- Errors from FFmpeg are now always logged.
- Improvements to snapshot caching.
- *Fix*: Streams should no longer end after roughly 3 minutes.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.1.1...v3.1.2

## [3.1.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.1.1) (2021-03-01)

### What's Changes
- Snapshots are now briefly cached. This will prevent bombarding the camera with requests for new snapshots when motion alerts are triggered.
- Improved messaging when cameras respond slowly.
- Minor tweaks.
- Updated dependencies.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.1.0...v3.1.1

## [3.1.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.1.0) (2021-02-20)

### What's Changes
#### Breaking Changes
- Complete rework of MQTT support. Now topics and messages are configurable per camera, which should allow any camera with MQTT support to work directly with this plugin. If you need compatibility with the way prior versions worked, you can follow [this config example](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html#legacy-compatibility).
- Dropped support for older versions of Homebridge, now requires version 1.1.3 or newer.

#### Other Changes
- *Fix*: Fixed warnings under Homebridge 1.3 when using switches.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.6...v3.1.0

## [3.0.6](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.6) (2021-02-17)

### What's Changes
- Added `motionDoorbell` to ring the doorbell when motion is activated in order to allow motion alerts to be displayed on Apple TVs.
- HTTP server now returns JSON to provide additional information to helper plugins.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.5...v3.0.6

## [3.0.5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.5) (2021-02-15)

### What's Changes
- Code cleanup and general housekeeping.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.4...v3.0.5

## [3.0.4](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.4) (2021-02-15)

### What's Changes
- Added warning when attempting to use videoFilter with the copy vcodec.
- Added support for connecting to an MQTT broker with TLS.
- Updated dependencies.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.3...v3.0.4

## [3.0.3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.3) (2020-09-02)

### What's Changes
- Updated dependencies.

### Note
- Homebridge 1.1.3 is now out. It is highly recommended to upgrade as it should completely resolve the issue that caused live video not to work while snapshots continued to update. Once you upgrade, `interfaceName` will no longer have any impact. At some point in the future this plugin will drop support for Homebridge 1.1.2 and lower and also remove the `interfaceName` option.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.2...v3.0.3

## [3.0.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.2) (2020-08-30)

### What's Changes
- Allow `=` in the URL for HTTP automation for systems that require it. Everything after the `=` will be ignored.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.1...v3.0.2

## [3.0.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.1) (2020-08-25)

### What's Changes
- *Fix*: Fixed an issue with inactive camera timeouts that could cause zombie FFmpeg processes.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v3.0.0...v3.0.1

## [3.0.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v3.0.0) (2020-08-24)

### What's Changes
### Breaking Changes
- `additionalCommandline` has been replaced by `encoderOptions` to better reflect it's intended use.
- `preserveRatio` has been removed and is now active as long as the default `videoFilter` list is active.

#### Other Changes
- This plugin now includes __experimental__ two-way audio support. Be aware that this feature is likely to be tweaked in the future, and a configuration that works now may need to be altered in the future.
- Better detection of audio and video streams. There should be very few scenarios where `mapvideo` or `mapaudio` are needed anymore, as FFmpeg's stream auto-selection is now set up.
- Default `videoFilter` can be disabled by including `none` in your comma-delimited list of filters.
- Further reorganization of the config UI.
- Fix: Corrected handling of inactive camera timeouts. You should no longer see timeout messages after cleanly closing a camera stream.
- *Fix*: Fixed `forceMax` not applying to resolution in some scenarios.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.5.0...v3.0.0

## [2.5.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.5.0) (2020-08-23)

### What's Changes
### Breaking Changes
- Horizontal and vertical flip have been removed. If you need these options, pass `hflip` and/or `vflip` in `videoFilter`.
- `forceMax` has resulted in the removal of `minBitrate`, as it is now redundant. To replicate the old behavior, set `maxBitrate` to the bitrate you want to use and set `forceMax` to true.
- `preserveRatio` is now a boolean to reduce confusion and support the better handling of that option.

- ### Other Changes
- `forceMax` has been added. This will force the use of `maxWidth`, `maxHeight`, `maxFPS`, and `maxBitrate` when set.
- If `maxWidth`, `maxHeight`, or `maxFPS` are set to `0`, the width, height, or framerate of the source will now be used for the output.
- If `maxBitrate` is set to `0`, the bitrate of the encoder will not be limited. I strongly recommend against this, but it is a better option than setting it to `999999` or similar values, as I've seen in some configs.
- Reorganized config UI options.
- *Fix:* Fix handling of IPv6 connections.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.7...v2.5.0

## [2.4.7](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.7) (2020-08-17)

### What's Changes
- Changed the way external IP address is determined. This should result in video streams working by default in more setups.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.6.0...v2.4.7

## [2.4.6](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.6) (2020-08-16)

### What's Changes
- *Fix:* Fix MQTT/HTTP automation when unbridge is used.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.5...v2.4.6

## [2.4.5](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.5) (2020-08-15)

### What's Changes
- Return messages and error codes when using HTTP automation.
- *Fix:* Fixed bug preventing MQTT/HTTP automation from working.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.4...v2.4.5

## [2.4.4](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.4) (2020-08-07)

### What's Changes
- Added support for unbridging specific cameras. This can aid with performance of the camera and Homebridge as a whole, but requires manually adding any unbridged cameras to HomeKit.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.3...v2.4.4

## [2.4.3](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.3) (2020-07-29)

### What's Changes
- Trigger switches are now turned on and off with HTTP or MQTT messages as well.
- Removed doorbell stateless switch because it had no functionality.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.2...v2.4.3

## [2.4.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.2) (2020-07-27)

### What's Changes
- Properly shut down sessions when devices go inactive.
- *Fix:* Fixed some debug messages.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.1...v2.4.2

## [2.4.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.1) (2020-07-24)

### What's Changes
- Added warning when multiple NICs detected.
- *Fix:* Fix error using copy vcodec.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.4.0...v2.4.1

## [2.4.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.4.0) (2020-07-24)

### What's Changes
- Major rework of code to make future maintenance easier.
- Added setting to limit HTTP server to listening on localhost only.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.3.2...v2.4.0

## [2.3.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.3.2) (2020-07-19)

### What's Changes
- FFmpeg processes are now killed when the iOS device goes inactive and when stopping Homebridge.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.3.1...v2.3.2

## [2.3.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.3.1) (2020-07-16)

### What's Changes
- Tweaks to logging to reduce confusion and provide more information.
- Added authentication support to MQTT.
- Reduced the FFmpeg log level in debug mode.
- *Fix:* The minimum bitrate option is now working again.
- *Fix:* Maximum bitrate and frame rate are no longer capped below what devices request when not set in the config.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.3.0...v2.3.1

## [2.3.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.3.0) (2020-07-14)

### What's Changes
- Added HTTP support for motion detection and doorbells.
- Separated MQTT doorbell and motion messages.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.8.0...v2.8.1

## [2.2.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.2.2) (2020-07-13)

### What's Changes
- Restored ability to specify which network interface to use.
- *Fix:* Fixed handling of non-printing characters in config.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.2.1...v2.2.2

## [2.2.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.2.1) (2020-07-11)

### What's Changes
- *Fix:* Fixed bug preventing Homebridge from starting.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.2.0...v2.2.1

## [2.2.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.2.0) (2020-07-11)

### What's Changes
- Now properly allows for changing camera manufacturer, model, etc.
- Minor tweaks to configuration UI screen.
- Update dependencies.
- *Fix:* Fixed a bug when the doorbellSwitch config option was enabled.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.1.1...v2.2.0

## [2.1.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.1.1) (2020-07-08)

### What's Changes
- Update Dependencies.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.1.0...v2.1.1

## [2.1.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.1.0) (2020-07-06)

### What's Changes
- Add MQTT support for Motion Detect (#572), thanks to [fennec622](https://github.com/fennec622).
  - See [MQTT Motion Wiki](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/wiki/MQTT-Motion) for more details.
- Add stateless button for doorbell cameras.
- Add option to disable manual automation switches.
- Re-Added videoFilter.
- *Fix:* Fixed most FFmpeg issues where users were receiving issues with ffmpeg exit 1 error.
- *Fix:* Fixed Logging.
- *Fix:* Fixed most videoFilter configs not working.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.0.1...v2.1.0

## [2.0.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.0.1) (2020-06-28)

### What's Changes
- Update Dependencies.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v2.0.0...v2.0.1

## [2.0.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v2.0.0) (2020-06-19)

### What's Changes
### Breaking Changes
- Code has been refactored to typescript, thanks to [Brandawg93](https://github.com/Brandawg93).
- Plugin requires homebridge >= 1.0.0.
- Cameras no longer need to be manually added to homebridge
	- Cameras are now bridged instead of being created as external accessories in homebridge. 
	- Once you update, you will see two copies of each of your cameras.
	- You will need to manually remove the old cameras from HomeKit by going into the cameras' settings and choosing "Remove Camera from Home". 
	- The new bridged cameras will not have this option, and will instead have a "Bridge" button.
	- You will also need to copy over any automations that you had tied to your cameras, such as motion detection.

### Other Changes
- Google Drive Upload has been removed in this update. PRs are welcome for other Video Cloud Options.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.3.0...v2.0.0

## [1.3.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.3.0) (2020-06-18)

### What's Changes
- Update ffmpeg-for-homebridge to 0.0.6.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.2.2...v1.3.0

## [1.2.2](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.2.2) (2020-05-28)

### What's Changes
- *Fix:* Fix for Fake Motion Sensor, it was not reseting after Motion Events.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.2.1...v1.2.2

## [1.2.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.2.1) (2020-05-28)

### What's Changes
- *Fix:* Fixes [#522](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/issues/522), Cleans Up and Condenses the code around the motion switch.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.2.0...v1.2.1

## [1.2.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.2.0) (2020-05-27)

### What's Changes
- Update ffmpeg-for-homebridge to 0.0.5

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.1.1...v1.2.0

## [1.1.1](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.1.1) (2020-05-14)

### What's Changes
- Adds debug log for `videoProcessor`.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.1.0...v1.1.1

## [1.1.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.1.0) (2020-05-13)

### What's Changes
- Adds an option to have a camera behave like a video doorbell, including a switch to trigger doorbell events (automate the switch to get notifications)
- Add Manufacturer, Model, Serial, and Firmware Revision into config.schema.json.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/v1.0.0...v1.1.0

## [1.0.0](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/releases/tag/v1.0.0) (2020-05-11)

### What's Changes
### Breaking Changes
- homebridge-camera-ffmpeg now comes bundled with it's own pre-built static ffmpeg binaries that are compiled with support for audio (libfdk-aac) and hardware decoding (h264_omx). The following platforms are supported:
  - Raspbian Linux - armv6l (armv7l)
  - Debian/Ubuntu Linux	- x86_64, armv7l, aarch64
  - Alpine Linux - x86_64, armv6l, aarch64
  - macOS (10.14+) - x86_64
  - Windows 10 - x86_64
- If your platform is not supported the plugin will fallback to using your global install of `ffmpeg` automatically.
- Should you wish to force the plugin to use the global install of `ffmpeg` instead of the provided copy, you can simply set `videoProcessor` option to `ffmpeg`. Example:
    ```json
    {
      "platform": "Camera-ffmpeg",
      "videoProcessor": "ffmpeg",
      "cameras": [
        ...
      ]
    }
    ```

### Other Changes
- Initial release.

**Full Changelog**: https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/compare/initial-commit...v1.0.0
