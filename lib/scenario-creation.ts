import { AsyncLocalStorage } from 'node:async_hooks';
import { type Context, DocumentModel, type Handler, ValidationError } from 'hydrooj';
import { builtIn, type ScenarioId } from './contest-features';
import { contestScenarios, isScenarioId, scenarioDefaults, type ScenarioOptions } from './contest-scenarios';
import { initializeMixedSites } from './site-store';

// Existing strict contests keep their saved profiles and scoring rule.
// New strict contests belong entirely to Hydro's own creation flow.
const scenarioRule = (rule: unknown) => rule === 'acm' || rule === 'ioi';

/** Use Hydro's native creator and its permission, input and schedule checks. */
export function applyScenarioCreation(ctx: Context, unavailable: ScenarioOptions['unavailable']) {
    const pending = new AsyncLocalStorage<{ id: ScenarioId; domain: string; owner: number; applied?: boolean }>();

    ctx.on('contest/before-add', doc => {
        if (!scenarioRule(doc.rule)) return;
        const scope = pending.getStore();
        if (scope && !scope.applied && scope.owner === doc.owner) {
            scope.applied = true;
            Object.assign(doc, scenarioDefaults(scope.id, unavailable, doc.rule));
        } else Object.assign(doc, { xcpcioProfile: { ...builtIn('training', doc.rule), revision: 1 }, allowPrint: false });
    });

    // Hydro assigns the id before awaiting document/add, then inserts the
    // contest. A failed plan write must stop creation before Web entry opens.
    ctx.on('document/add', async doc => {
        const scope = pending.getStore();
        if (scope?.id !== 'mixed' || !scope.applied || doc.docType !== DocumentModel.TYPE_CONTEST
            || doc.owner !== scope.owner || doc.domainId !== scope.domain || !doc.hcbSitesRequired) return;
        await initializeMixedSites(ctx, doc);
    });

    ctx.on('handler/after/ContestEdit#get', (handler: Handler) => {
        if (handler.args.tid || !handler.UiContext) return;
        const id = handler.request.query?.scenario;
        const values = { hcbScenarios: contestScenarios, hcbScenario: isScenarioId(id) ? id : undefined };
        Object.assign(handler.UiContext, values);
        Object.assign(handler.response.body, values);
    });

    ctx.on('handler/before-operation/ContestEdit', (handler: Handler) => {
        if (handler.args.tid || handler.request.body?.operation !== 'update') return;
        const id = handler.request.body.hcbScenario;
        if (id === undefined || id === '') return;
        if (!isScenarioId(id) || !scenarioRule(handler.args.rule)) throw new ValidationError('hcbScenario', '比赛场景支持 ACM 和 IOI');
        const native = handler as Handler & { postUpdate(args: Handler['args']): Promise<unknown> };
        const create = native.postUpdate.bind(native);
        native.postUpdate = args => pending.run({ id, owner: handler.user._id, domain: handler.domain._id }, async () => {
            const result = await create({ ...args, allowPrint: false });
            const tid = handler.response.body?.tid;
            if (id === 'mixed' && tid) handler.response.redirect = handler.url('contest_hcb_sites', { tid });
            return result;
        });
    });
}
