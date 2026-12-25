import { aggregationHandler } from '@/lib/aggregation/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = aggregationHandler('carton');
