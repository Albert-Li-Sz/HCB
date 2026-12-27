// Activate the worker's HTTP layers only in the disposable Hydro CLI profile.
module.exports = async function activateTestHTTP(ctx) {
    if (!/^hcb_review_[a-f0-9]{32}$/.test(ctx.db.db.databaseName) || ctx.db.db.databaseName !== process.env.TRIAL_DB)
        throw Error('Wrong test database');
    // The CLI has a WebService, but deliberately skips the worker's domain,
    // session and user layers. Register those same layers on its existing server.
    const cli = process.env.HYDRO_CLI;
    delete process.env.HYDRO_CLI;
    try {
        await require('hydrooj/src/service/server').apply({
            plugin() {},
            i18n: ctx.i18n,
            inject: (_, init) =>
                init(
                    new Proxy(ctx, {
                        get(target, key) {
                            if (key === 'on') return (name, hook) => ctx.on(name, hook, true);
                            if (key === 'oauth') return target.get('oauth') || { providers: {} };
                            return target[key];
                        },
                    }),
                ),
        });
    } finally {
        process.env.HYDRO_CLI = cli;
    }
}
