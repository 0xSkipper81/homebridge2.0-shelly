const colorConvert = require('color-convert')

const { handleFailedRequest } = require('../util/error-handlers')

/**
 * Converts a color temperature in Kelvin to an approximate RGB color
 * (Tanner Helland's approximation). Used to show the right color in HomeKit
 * while the light is in white mode.
 */
const kelvinToRgb = kelvin => {
  const t = kelvin / 100
  let r, g, b

  if (t <= 66) {
    r = 255
    g = 99.4708025861 * Math.log(t) - 161.1195681661
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592)
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492)
    b = 255
  }

  const clamp = v => Math.max(0, Math.min(255, Math.round(v)))
  return [clamp(r), clamp(g), clamp(b)]
}

const kelvinToMired = k => Math.round(1000000 / k)
const miredToKelvin = m => Math.round(1000000 / m)
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

/**
 * Driver for lights with native white LEDs and a native white mode with color
 * temperature (Shelly Bulb RGBW / Shelly Color Bulb).
 */
class NativeWhiteDriver {
  constructor(device, colorMode, config = {}) {
    this.device = device
    this.colorMode = colorMode
    this.minKelvin = config.minKelvin || 3000
    this.maxKelvin = config.maxKelvin || 6500
    this.properties = ['switch', 'mode', 'brightness', 'gain',
      'colorTemperature', 'red', 'green', 'blue', 'white']
  }

  readState() {
    const d = this.device
    if (d.mode === 'white') {
      return {
        on: d.switch,
        mode: 'white',
        brightness: d.brightness,
        kelvin: d.colorTemperature,
      }
    }
    return {
      on: d.switch,
      mode: 'color',
      brightness: d.gain,
      rgb: [d.red, d.green, d.blue],
    }
  }

  apply({ on, brightness, mode, kelvin, rgb }) {
    if (mode === 'white') {
      return this.device.setWhite(kelvin, brightness, on)
    }
    const opts = {
      switch: on,
      gain: brightness,
      red: rgb[0],
      green: rgb[1],
      blue: rgb[2],
    }
    if (this.colorMode === 'rgbw') {
      opts.white = Math.round(Math.min(...rgb) * (brightness / 100))
    } else {
      opts.white = 0
    }
    return this.device.setColor(opts)
  }

  setSwitch(on) {
    const d = this.device
    if (d.mode === 'white') {
      return d.setWhite(d.colorTemperature, d.brightness, on)
    }
    return d.setColor({ switch: on })
  }
}

/**
 * Driver for RGBW controllers without a native white mode (Shelly RGBW2 in
 * color mode). White is mixed from the RGB and W channels by interpolating
 * between a configured warm and cold mix.
 */
class MixedWhiteDriver {
  constructor(device, colorMode, config = {}) {
    this.device = device
    this.colorMode = colorMode
    this.warm = Object.assign(
      { kelvin: 2700, red: 255, green: 102, blue: 0, white: 255 },
      config.warm
    )
    this.cold = Object.assign(
      { kelvin: 6500, red: 255, green: 255, blue: 255, white: 255 },
      config.cold
    )
    this.minKelvin = this.warm.kelvin
    this.maxKelvin = this.cold.kelvin
    this.properties = ['switch', 'gain', 'red', 'green', 'blue', 'white']
  }

  /**
   * Returns the RGBW mix for the given color temperature.
   */
  mix(kelvin) {
    const mw = kelvinToMired(this.warm.kelvin)
    const mc = kelvinToMired(this.cold.kelvin)
    const t = mw === mc
      ? 0
      : clamp((kelvinToMired(kelvin) - mc) / (mw - mc), 0, 1)
    const lerp = k =>
      Math.round(this.cold[k] + (this.warm[k] - this.cold[k]) * t)
    return {
      red: lerp('red'),
      green: lerp('green'),
      blue: lerp('blue'),
      white: lerp('white'),
    }
  }

  /**
   * Finds the color temperature whose mix is closest to the given channels.
   * Returns null if no mix is close enough, i.e. the light shows a color.
   */
  matchKelvin(channels) {
    let best = null
    const steps = 50
    const mw = kelvinToMired(this.warm.kelvin)
    const mc = kelvinToMired(this.cold.kelvin)
    for (let i = 0; i <= steps; i++) {
      const kelvin = miredToKelvin(mc + (mw - mc) * i / steps)
      const m = this.mix(kelvin)
      const dist = Math.max(
        Math.abs(m.red - channels.red),
        Math.abs(m.green - channels.green),
        Math.abs(m.blue - channels.blue),
        Math.abs(m.white - channels.white)
      )
      if (best === null || dist < best.dist) {
        best = { kelvin, dist }
      }
    }
    return best && best.dist <= 25 ? best.kelvin : null
  }

  readState() {
    const d = this.device
    const brightness = d.gain
    // the white channel is scaled by the brightness, undo that for matching
    const white = brightness > 0
      ? Math.min(255, Math.round(d.white * 100 / brightness))
      : d.white
    const kelvin = d.white > 0
      ? this.matchKelvin({ red: d.red, green: d.green, blue: d.blue, white })
      : null

    if (kelvin !== null) {
      return { on: d.switch, mode: 'white', brightness, kelvin }
    }
    return {
      on: d.switch,
      mode: 'color',
      brightness,
      rgb: [d.red, d.green, d.blue],
    }
  }

  apply({ on, brightness, mode, kelvin, rgb }) {
    let channels
    if (mode === 'white') {
      const m = this.mix(kelvin)
      channels = {
        red: m.red,
        green: m.green,
        blue: m.blue,
        white: Math.round(m.white * (brightness / 100)),
      }
    } else {
      channels = {
        red: rgb[0],
        green: rgb[1],
        blue: rgb[2],
        white: this.colorMode === 'rgbw'
          ? Math.round(Math.min(...rgb) * (brightness / 100))
          : 0,
      }
    }
    return this.device.setColor(Object.assign(
      { switch: on, gain: brightness },
      channels
    ))
  }

  setSwitch(on) {
    return this.device.setColor({ switch: on })
  }
}

module.exports = homebridge => {
  const { Ability } = require('./base')(homebridge)
  const Characteristic = homebridge.hap.Characteristic
  const Service = homebridge.hap.Service

  /**
   * A lightbulb with both a color (hue/saturation) and a white (color
   * temperature) mode. Selecting a color temperature in HomeKit uses the
   * light's white LEDs instead of mixing white from RGB.
   */
  class WhiteColorLightbulbAbility extends Ability {
    /**
     * @param {object} driver - A NativeWhiteDriver or MixedWhiteDriver.
     * @param {object} options - whiteSaturationThreshold: colors with a
     * saturation at or below this value are shown in white mode.
     */
    constructor(driver, options = {}) {
      super()

      this.driver = driver
      this.whiteSaturationThreshold =
        typeof options.whiteSaturationThreshold === 'number'
          ? options.whiteSaturationThreshold
          : 10

      this.mode = 'white'
      this.hue = 0
      this.saturation = 0
      this.mired = kelvinToMired(driver.minKelvin)

      this._deviceLightTimeout = null
      this._deviceChangeTimeout = null
      this._changeHandler = this._deviceChangeHandler.bind(this)
    }

    get service() {
      return this.platformAccessory.getService(Service.Lightbulb)
    }

    get minMired() {
      return kelvinToMired(this.driver.maxKelvin)
    }

    get maxMired() {
      return kelvinToMired(this.driver.minKelvin)
    }

    _createService() {
      return new Service.Lightbulb()
    }

    _setupEventHandlers() {
      super._setupEventHandlers()

      const service = this.service

      // also works for cached accessories created before this ability existed
      service.getCharacteristic(Characteristic.ColorTemperature)
        .updateValue(this.maxMired)
        .setProps({ minValue: this.minMired, maxValue: this.maxMired })

      this._readDeviceState()
      this._updateCharacteristics()

      service.getCharacteristic(Characteristic.On)
        .onSet(value => {
          this.on = value
          this._updateDeviceLightDebounced()
        })
        .onGet(() => this.on)

      service.getCharacteristic(Characteristic.Brightness)
        .onSet(value => {
          this.brightness = value
          this._updateDeviceLightDebounced()
        })
        .onGet(() => this.brightness)

      service.getCharacteristic(Characteristic.Hue)
        .onSet(value => {
          this.hue = value
          this.mode = 'color'
          this._updateDeviceLightDebounced()
        })
        .onGet(() => this.hue)

      service.getCharacteristic(Characteristic.Saturation)
        .onSet(value => {
          this.saturation = value
          this.mode = 'color'
          this._updateDeviceLightDebounced()
        })
        .onGet(() => this.saturation)

      service.getCharacteristic(Characteristic.ColorTemperature)
        .onSet(value => {
          this.mired = clamp(value, this.minMired, this.maxMired)
          this.mode = 'white'
          this._updateDeviceLightDebounced()
        })
        .onGet(() => this.mired)

      for (const p of this.driver.properties) {
        this.device.on('change:' + p, this._changeHandler)
      }
    }

    /**
     * Reads the current state from the device into this.on, this.brightness,
     * this.mode and the color properties.
     */
    _readDeviceState() {
      const s = this.driver.readState()
      this.on = s.on
      this.brightness = clamp(s.brightness || 0, 0, 100)
      this.mode = s.mode

      if (s.mode === 'white') {
        if (s.kelvin) {
          this.mired = clamp(kelvinToMired(s.kelvin), this.minMired,
            this.maxMired)
        }
        this._setHueSaturationFromMired()
      } else {
        const hsv = colorConvert.rgb.hsv(s.rgb)
        this.hue = hsv[0]
        this.saturation = hsv[1]
      }
    }

    _setHueSaturationFromMired() {
      const hsv = colorConvert.rgb.hsv(kelvinToRgb(miredToKelvin(this.mired)))
      this.hue = hsv[0]
      this.saturation = hsv[1]
    }

    /**
     * Pushes the current state to HomeKit without triggering set handlers.
     */
    _updateCharacteristics() {
      const service = this.service
      service.getCharacteristic(Characteristic.On).updateValue(this.on)
      service.getCharacteristic(Characteristic.Brightness)
        .updateValue(this.brightness)
      service.getCharacteristic(Characteristic.Hue).updateValue(this.hue)
      service.getCharacteristic(Characteristic.Saturation)
        .updateValue(this.saturation)
      service.getCharacteristic(Characteristic.ColorTemperature)
        .updateValue(this.mired)
    }

    _updateDeviceLightDebounced() {
      if (this._deviceLightTimeout !== null) {
        return
      }

      this._deviceLightTimeout = setTimeout(() => {
        this._deviceLightTimeout = null
        this._updateDeviceLight()
      }, 100)
    }

    async _updateDeviceLight() {
      // "white" picked from the color wheel: use the white LEDs instead
      if (this.mode === 'color' &&
          this.saturation <= this.whiteSaturationThreshold) {
        this.mode = 'white'
      }

      if (this.mode === 'white') {
        this._setHueSaturationFromMired()
      }

      const state = {
        on: this.on,
        // Shelly devices don't accept a brightness value of 0
        brightness: Math.max(Math.round(this.brightness), 1),
        mode: this.mode,
        // round to 10 K and keep within the range the light supports
        kelvin: clamp(Math.round(miredToKelvin(this.mired) / 10) * 10,
          this.driver.minKelvin, this.driver.maxKelvin),
        rgb: colorConvert.hsv.rgb(this.hue, this.saturation, 100),
      }

      this.log.debug(
        'Setting light of device',
        this.device.type,
        this.device.id,
        'to',
        state.on ? 'on,' : 'off,',
        state.brightness + '%,',
        state.mode === 'white'
          ? 'white ' + state.kelvin + 'K'
          : 'color (' + state.rgb.join(',') + ')'
      )

      try {
        await this.driver.apply(state)
      } catch (e) {
        handleFailedRequest(this.log, this.device, e, 'Failed to set light')
      }

      this._updateCharacteristics()
    }

    _deviceChangeHandler() {
      if (this._deviceChangeTimeout !== null) {
        return
      }

      this._deviceChangeTimeout = setTimeout(() => {
        this._deviceChangeTimeout = null
        // a HomeKit change is pending, it will overwrite the device state
        if (this._deviceLightTimeout !== null || !this.device) {
          return
        }
        this._readDeviceState()
        this._updateCharacteristics()
      }, 100)
    }

    detach() {
      for (const t of ['_deviceLightTimeout', '_deviceChangeTimeout']) {
        if (this[t] !== null) {
          clearTimeout(this[t])
          this[t] = null
        }
      }

      for (const p of this.driver.properties) {
        this.device.removeListener('change:' + p, this._changeHandler)
      }

      super.detach()
    }
  }

  return WhiteColorLightbulbAbility
}

module.exports.NativeWhiteDriver = NativeWhiteDriver
module.exports.MixedWhiteDriver = MixedWhiteDriver
module.exports.kelvinToRgb = kelvinToRgb
