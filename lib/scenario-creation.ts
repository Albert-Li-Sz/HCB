import { AsyncLocalStorage } from 'node:async_hooks';
import { type Context, type Handler, ValidationError } from 'hydrooj';
import { builtIn, type ScenarioId } from './contest-features';
import { contestScenarios, isScenarioId, scenarioDefaults, type ScenarioOptions } from './contest-scenarios';

/** Use Hydro's native creator and its permission, input and schedule checks. */
export function applyScenarioCreation(ctx: Context, unavailable: ScenarioOptions['unavailable']) {
    const pending = new AsyncLocalStorage<{ id: ScenarioId; owner: number; applied: boolean }>();

    ctx.on('contest/before-add', doc => {
        if (doc.rule !== 'acm') return;
        const scope = pending.getStore();
        if (scope && !scope.applied && scope.owner === doc.owner) {
            scope.applied = true;
            Object.assign(doc, scenarioDefaults(scope.id, unavailable));
        } else Object.assign(doc, { xcpcioProfile: { ...builtIn('training'), revision: 1 }, allowPrint: false });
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
        if (!isScenarioId(id) || handler.args.rule !== 'acm') throw new ValidationError('hcbScenario', '请为 ACM 比赛选择有效的比赛场景');
        const native = handler as Handler & { postUpdate(args: Handler['args']): Promise<unknown> };
        const create = native.postUpdate.bind(native);
        native.postUpdate = args => pending.run({ id, owner: handler.user._id, applied: false },
            () => create({ ...args, allowPrint: false }));
    });
}
