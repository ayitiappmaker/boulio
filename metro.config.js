const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const decoderBridge = path.join(__dirname, 'src/lib/routerSafeDecoder.cjs')

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fromQueryString = context.originModulePath?.replaceAll('\\', '/').endsWith('/query-string/index.js')
  const target = moduleName === 'decode-uri-component' && fromQueryString ? decoderBridge : moduleName
  return context.resolveRequest(context, target, platform)
}

module.exports = config
