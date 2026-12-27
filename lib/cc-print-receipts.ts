import { ContestModel, DocumentModel, ObjectId, type Context } from 'hydrooj';
import { printReceipts } from './print-receipts';

export function ccPrintReceipts(ctx: Context) {
    return printReceipts(ctx, { ContestModel, DocumentModel, ObjectId }, 'hcb.cc.printReceipts');
}
