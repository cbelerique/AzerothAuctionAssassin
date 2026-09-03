function shouldSendTelegramForRun(configured, options = {}) {
  return Boolean(configured) && options.vendorOnly !== true
}

module.exports = {
  shouldSendTelegramForRun,
}
