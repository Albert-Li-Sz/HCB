import { Schema, type Context } from 'hydrooj';
import { bindRegistration, type RegistrationService } from './registration-service';

export const registrationConfig = Schema.object({
    enabled: Schema.boolean().default(true).description('启用注册资料及报名检查。新用户必填六项，已有用户报名时补齐'),
    profileCompletion: Schema.union(['profile', 'remind', 'required']).default('profile')
        .description('老用户补填提示。profile 只在资料页提示，remind 登录后提醒，required 访问普通页面前补齐'),
    studentIdUniqueness: Schema.union(['off', 'school', 'global']).default('off')
        .description('学号查重范围。off 关闭，school 同校，global 全站'),
    showPrivacyNotice: Schema.boolean().default(true).description('注册时显示资料用途及可见范围'),
    privacyNotice: Schema.string().role('textarea').default('').description('自定义资料说明，留空采用默认说明'),
    cpoauth: Schema.object({
        enabled: Schema.boolean().default(false).description('启用 CP OAuth 登录与绑定，需同时配置客户端凭据'),
        clientId: Schema.string().default('').description('CP OAuth client_id'),
        clientSecret: Schema.string().role('secret').default('').description('CP OAuth client_secret'),
        promptAfterRegister: Schema.boolean().default(true).description('注册后提示绑定 CP OAuth'),
        syncCompetitiveData: Schema.boolean().default(true).description('允许个人手动同步竞赛账号和 Rating'),
    }).description('CP OAuth（可选）'),
}).description('注册资料与报名');

export function applyRegistration(ctx: Context, config?: ReturnType<typeof registrationConfig>) {
    // Hydro collects all addon names before loading the first entry point.
    // Never register the same settings, routes or OAuth provider twice.
    const addons = (globalThis as { addons?: Record<string, unknown> }).addons;
    if (addons && Object.hasOwn(addons, 'hydro-registration-profile')) {
        ctx.logger('xcpcio').warn('检测到独立版 hydro-registration-profile，由独立版提供注册页与登录。HCB 将沿用其学号查重和核验锁。');
        const { createProfiles } = require('./registration/profile-store.js') as {
            createProfiles(context: Context, mode: string): RegistrationService;
        };
        let last: string | undefined;
        const sync = () => {
            const option = ctx.get('setting')?.get('hydro-registration-profile.studentIdUniqueness');
            const mode = option === 'school' || option === 'global' ? option : 'off';
            if (mode === last) return;
            bindRegistration(ctx, createProfiles(ctx, mode), config?.enabled !== false);
            last = mode;
        };
        sync();
        ctx.on('app/started', sync);
        ctx.on('system/setting', sync);
        return;
    }
    if (config?.enabled === false) return;
    const { apply } = require('./registration/index.js') as {
        apply(context: Context, options?: ReturnType<typeof registrationConfig>): RegistrationService;
    };
    bindRegistration(ctx, apply(ctx, config));
}
