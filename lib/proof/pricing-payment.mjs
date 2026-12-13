// Builds the transfer the wallet signs. This module never holds a signing key.
import { Buffer } from 'buffer';
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { decode58 } from './core.mjs';

const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const pricingMemo = reference => 'POT-ORDER:' + reference;

export function buildPricingTransaction(order, blockhash) {
  if (!order || order.wallet === order.receiving || typeof blockhash !== 'string' || decode58(blockhash).length !== 32) {
    throw Error('The saved payment is invalid.');
  }
  const payer = new PublicKey(order.wallet);
  const reference = new PublicKey(order.reference);
  const memo = new TransactionInstruction({
    programId: new PublicKey(MEMO),
    keys: [],
    data: Buffer.from(pricingMemo(order.reference), 'utf8'),
  });
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
  if (order.asset === 'SOL') {
    if (!Number.isSafeInteger(order.lamports) || order.lamports <= 0) throw Error('The saved payment is invalid.');
    const transfer = SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(order.receiving), lamports: order.lamports });
    transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
    return tx.add(memo, transfer);
  }
  if (order.asset !== 'USDC' || !/^\d+$/.test(order.usdcAmount || '')) throw Error('The saved payment is invalid.');
  // SPL Token's instruction builders reference a global Buffer. Browsers may
  // lack that Node API, even when the connected wallet supports USDC.
  if (typeof window !== 'undefined') globalThis.Buffer ??= Buffer;
  const mint = new PublicKey(USDC_MINT);
  const source = getAssociatedTokenAddressSync(mint, payer);
  const destination = new PublicKey(order.usdcAccount);
  const amount = BigInt(order.usdcAmount);
  const transfer = createTransferCheckedInstruction(source, mint, destination, payer, amount, 6);
  transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
  const create = createAssociatedTokenAccountIdempotentInstruction(payer, destination, new PublicKey(order.receiving), mint);
  return tx.add(create, memo, transfer);
}
