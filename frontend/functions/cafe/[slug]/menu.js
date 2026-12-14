import { cafeMeta } from '../../../edge/cafeMeta.js';

// /cafe/:slug/menu
export const onRequestGet = (ctx) => cafeMeta(ctx, ctx.params.slug);
