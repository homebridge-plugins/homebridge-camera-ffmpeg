/**
 * What a source of a camera's events, such as its own ONVIF motion detection, may do to the
 * camera's sensors in HomeKit, and how the platform runs such a source. The platform implements
 * CameraEvents with the handlers that MQTT, HTTP and the switches already use, so that every
 * source shares their behaviour (the doorbell on motion, the trigger switches, the snapshot).
 */
export interface MotionReport {
  /**
   * The source ends the motion itself: the motion stays on, past the camera's motionTimeout, until
   * the source reports that it has ended. Without it, motionTimeout ends it as for MQTT and HTTP.
   */
  hold?: boolean
}

export interface CameraEvents {
  /** The camera's name, as the log shows it. */
  readonly name: string
  /** Motion starts or ends. A camera without the motion sensor ignores it. */
  reportMotion: (active: boolean, report?: MotionReport) => void
  /** The doorbell is pressed. A camera without the doorbell ignores it. */
  ringDoorbell: () => void
}

/** A source of a camera's events that runs as long as Homebridge does. */
export interface EventSource {
  /** Starts listening. It never throws: a camera that cannot be reached is tried again later. */
  start: () => void
  /** Stops listening and lets the camera go. It never rejects. */
  stop: () => Promise<void>
}
