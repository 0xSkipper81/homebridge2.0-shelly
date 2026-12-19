
module.exports = homebridge => {
  const Categories = require('../util/categories')(homebridge)
  const ColorLightbulbAbility =
    require('../abilities/color-lightbulb')(homebridge)
  const LightbulbAbility = require('../abilities/lightbulb')(homebridge)
  const WhiteColorLightbulbAbility =
    require('../abilities/white-color-lightbulb')(homebridge)
  const {
    NativeWhiteDriver,
    MixedWhiteDriver,
  } = require('../abilities/white-color-lightbulb')

  /**
   * Returns a driver for lights that can show white with their white LEDs,
   * or null if the device type is not supported.
   */
  const createWhiteDriver = (device, colorMode, config) => {
    switch (device.type) {
      case 'SHBLB-1':
      case 'SHCB-1':
        return new NativeWhiteDriver(device, colorMode, config.whiteRange)
      case 'SHRGBW2':
        return new MixedWhiteDriver(device, colorMode, config.whiteMix)
      default:
        return null
    }
  }
  const { ShellyAccessory } = require('./base')(homebridge)

  class ShellyColorLightbulbAccessory extends ShellyAccessory {
    constructor(device, index, config, log) {
      super('colorLightbulb', device, index, config, log)

      const colorMode = config.colorMode || 'rgbw'

      if (colorMode !== 'rgb' && colorMode !== 'rgbw') {
        throw new Error(`Invalid color mode "${colorMode}"`)
      }

      const driver = config.colorTemperature === false
        ? null
        : createWhiteDriver(device, colorMode, config)

      if (driver) {
        this.whiteDriver = driver
        this.abilities.push(new WhiteColorLightbulbAbility(driver, {
          whiteSaturationThreshold: config.whiteSaturationThreshold,
        }))
        return
      }

      this.abilities.push(new ColorLightbulbAbility(
        'switch',
        'gain',
        'red',
        'green',
        'blue',
        'white',
        this.setLight.bind(this),
        colorMode
      ))
    }

    get category() {
      return Categories.LIGHTBULB
    }

    /**
     * Sets the light according to the supplied options.
     * @returns {Promise} A Promise that resolves when the state of the relay
     * has been updated.
     */
    setLight(opts) {
      if (this.whiteDriver && Object.keys(opts).length === 1 &&
          Object.prototype.hasOwnProperty.call(opts, 'switch')) {
        return this.whiteDriver.setSwitch(opts.switch)
      }
      return this.device.setColor(opts)
    }

    identify(paired, callback) {
      super.identify(paired, () => {
        this._identifyBySwitching(
          this.device.switch,
          state => this.setLight({ switch: state }),
          callback
        )
      })
    }
  }

  class ShellyColorTemperatureLightbulbAccessory extends ShellyAccessory {
    constructor(device, index, config, log) {
      super('colorTemperatureLightbulb', device, index, config, log)

      this.abilities.push(new LightbulbAbility(
        'switch',
        'brightness',
        this.setLight.bind(this),
        'colorTemperature'
      ))
    }

    get category() {
      return Categories.LIGHTBULB
    }

    /**
     * Sets the light according to the supplied options.
     * @returns {Promise} A Promise that resolves when the state of the relay
     * has been updated.
     */
    setLight(opts) {
      return this.device.setWhite(
        opts.colorTemperature,
        opts.brightness,
        opts.switch
      )
    }

    identify(paired, callback) {
      super.identify(paired, () => {
        this._identifyBySwitching(
          this.device.switch,
          state => this.setLight({
            colorTemperature: this.device.colorTemperature,
            brightness: this.device.brightness,
            switch: state,
          }),
          callback
        )
      })
    }
  }

  class ShellyWhiteLightbulbAccessory extends ShellyAccessory {
    constructor(device, index, config, log) {
      super('whiteLightbulb', device, index, config, log)

      this.abilities.push(new LightbulbAbility(
        'switch',
        'brightness',
        this.setLight.bind(this)
      ))
    }

    get category() {
      return Categories.LIGHTBULB
    }

    /**
     * Sets the light according to the supplied options.
     * @returns {Promise} A Promise that resolves when the state of the relay
     * has been updated.
     */
    setLight(opts) {
      return this.device.setWhite(opts.brightness, opts.switch)
    }

    identify(paired, callback) {
      super.identify(paired, () => {
        this._identifyBySwitching(
          this.device.switch,
          state => this.setLight({
            brightness: this.device.brightness,
            switch: state,
          }),
          callback
        )
      })
    }
  }

  class ShellyRGBW2WhiteLightbulbAccessory extends ShellyAccessory {
    constructor(device, index, config, log) {
      super('whiteLightbulb', device, index, config, log)

      this.abilities.push(new LightbulbAbility(
        'switch' + index,
        'brightness' + index,
        this.setLight.bind(this)
      ))
    }

    get category() {
      return Categories.LIGHTBULB
    }

    /**
     * Sets the light according to the supplied options.
     * @returns {Promise} A Promise that resolves when the state of the relay
     * has been updated.
     */
    setLight(opts) {
      return this.device.setWhite(
        this.index,
        opts['brightness' + this.index],
        opts['switch' + this.index]
      )
    }

    identify(paired, callback) {
      super.identify(paired, () => {
        this._identifyBySwitching(
          this.device['switch' + this.index],
          state => this.setLight({
            ['brightness' + this.index]: this.device['brightness' + this.index],
            ['switch' + this.index]: state,
          }),
          callback
        )
      })
    }
  }

  return {
    ShellyColorLightbulbAccessory,
    ShellyColorTemperatureLightbulbAccessory,
    ShellyWhiteLightbulbAccessory,
    ShellyRGBW2WhiteLightbulbAccessory,
  }
}
