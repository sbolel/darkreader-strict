// Match the raw-text imports used by the release bundler.
module.exports = {
    process(source) {
        return {code: `module.exports = ${JSON.stringify(source)};`};
    },
};
