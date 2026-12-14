import { cafeMeta } from '../../../edge/cafeMeta.js';

// /cafe/:slug
export const onRequestGet = (ctx) => cafeMeta(ctx, ctx.params.slug);
