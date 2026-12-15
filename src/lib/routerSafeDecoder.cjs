// query-string@7 expects a CommonJS function. Use the patched upstream decoder.
module.exports = require('decode-uri-component-fixed').default
