import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,SystemInstruction} from '@solana/web3.js';
import {encode58} from '../lib/proof/core.mjs';
import {approveScanPayment,buildScanPayment,freshScanBlockhash,readScanPaymentTrace,recordScanPaymentStep,SCAN_BLOCKHASH_MAX_AGE_MS,SCAN_BLOCKHASH_REFRESH_MS,SCAN_PAYMENT_TRACE_KEY,scanPaymentAttemptKey,scanPaymentTraceText,scanWalletChoices} from '../lib/proof/scan-wallet-payment.mjs';
import {setWalletPaymentApproving,walletPaymentApproving,walletProviders} from '../lib/proof/wallet-session-client.mjs';
const key=byte=>encode58(new Uint8Array(32).fill(byte));
const [wallet,treasury,reference,blockhash]=[3,4,5,6].map(key);
const order={wallet,treasury,reference,lamports:15_000_000,plan:'single'};
const unsigned=order=>buildScanPayment(order,blockhash).serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64');
const simulated=unsigned(order);
const signature=encode58(new Uint8Array(64).fill(7));
const provider=(address,fn)=>({publicKey:address,signAndSendTransaction:fn});
const storage=()=>{const values=new Map();return {getItem:key=>values.get(key),setItem:(key,v)=>values.set(key,v),removeItem:key=>values.delete(key)};};

test('payment picker keeps the standard wallet for this exact account and ignores injected aliases',()=>{
  const scope=new EventTarget();
  scope.phantom={solana:provider(wallet,()=>assert.fail('legacy phantom must not be used'))};
  scope.solana=provider(treasury,()=>assert.fail('wrong wallet must not open'));
  const features=['solana:signMessage','solana:signAndSendTransaction'];
  const account={address:wallet,chains:['solana:mainnet'],features};
  const other={address:treasury,chains:['solana:mainnet'],features};
  const standard=(name,row)=>({name,chains:['solana:mainnet'],accounts:[row],features:{
    'standard:connect':{connect:async()=>({accounts:[row]})},
    'standard:events':{on:()=>()=>{}},
    'solana:signMessage':{signMessage:async()=>[{signature:new Uint8Array(64)}]},
    'solana:signAndSendTransaction':{supportedTransactionVersions:['legacy'],signAndSendTransaction:()=>assert.fail('detection must not send')},
  }});
  scope.addEventListener('wallet-standard:app-ready',event=>{
    event.detail.register(standard('Phantom',account),standard('Solflare',other));
  });
  const chosen=scanWalletChoices(scope,wallet);
  assert.deepEqual(chosen.map(row=>row.name),['Phantom']);
  assert.equal(chosen[0].provider.publicKey,wallet);
});
test('Wallet Standard self-custody adapters register and can send for their selected account',async()=>{
  const scope=new EventTarget();
  const features=['solana:signMessage','solana:signAndSendTransaction'],account={address:wallet,chains:['solana:mainnet'],features};
  scope.addEventListener('wallet-standard:app-ready',({detail})=>detail.register({
    name:'Ledger',chains:['solana:mainnet'],accounts:[account],features:{
      'standard:connect':{connect:async()=>({accounts:[account]})},
      'standard:events':{on:()=>()=>{}},
      'solana:signMessage':{signMessage:async()=>[{signature:new Uint8Array(64)}]},
      'solana:signAndSendTransaction':{supportedTransactionVersions:['legacy'],signAndSendTransaction:async(input)=>{
        assert.equal(input.chain,'solana:mainnet');
        assert.equal(input.account,account);
        assert.ok(input.transaction instanceof Uint8Array && input.transaction.length>100);
        return [{signature:new Uint8Array(64).fill(7)}];
      }},
    }
  }));
  const [ledger]=walletProviders(scope);
  assert.equal((await ledger.provider.connect()).publicKey,wallet);
  assert.equal(scanWalletChoices(scope,wallet)[0].name,'Ledger');
  assert.equal((await ledger.provider.signAndSendTransaction(buildScanPayment(order,blockhash))).signature,signature);
});
test('wallet receives the exact saved invoice, with a single transfer and required memo and reference',async()=>{
  const pending=storage(),payment=await approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,
    provider:provider(wallet,async tx=>{
      assert.equal(tx.feePayer.toBase58(),wallet);assert.equal(tx.recentBlockhash,blockhash);assert.equal(tx.instructions.length,2);
      assert.equal(tx.instructions[0].data.toString(),'POT-ORDER:'+reference);
      const decoded=SystemInstruction.decodeTransfer(tx.instructions[1]);
      assert.equal(decoded.toPubkey.toBase58(),treasury);assert.equal(decoded.lamports,BigInt(order.lamports));
      assert.equal(tx.instructions[1].keys.at(-1).pubkey.toBase58(),reference);
      return {signature};
    }),
  });
  assert.equal(payment,signature);
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),signature);
  await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,provider:provider(wallet,()=>assert.fail('no duplicate'))}),/already have been submitted/);
});
test('an empty or unusable wallet return stays pending and does not open a second approval',async()=>{
  for(const result of [undefined,null,{},'',{signature:''},{signature:'not-a-signature'}]){
    const pending=storage();let opened=0;
    await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,
      provider:provider(wallet,async()=>{opened++;return result;})}),/could not be confirmed/);
    assert.equal(pending.getItem(scanPaymentAttemptKey(order)),'pending');
    await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,
      provider:provider(wallet,async()=>{opened++;return {signature};})}),/already have been submitted/);
    assert.equal(opened,1);
  }
});
test('wrong or changed wallet never opens; an explicit rejection clears the attempt, but ambiguous errors do not',async()=>{
  const pending=storage(),base={order,blockhash,simulated,storage:pending,stillCurrent:()=>true};
  await assert.rejects(approveScanPayment({...base,provider:provider(treasury,()=>assert.fail())}),/wallet changed/);
  await assert.rejects(approveScanPayment({...base,stillCurrent:()=>false,provider:provider(wallet,()=>assert.fail())}),/wallet changed/);
  await assert.rejects(approveScanPayment({...base,provider:provider(wallet,()=>{throw Object.assign(Error(),{code:4001});})}),/Payment cancelled/);
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),undefined);
  await assert.rejects(approveScanPayment({...base,provider:provider(wallet,()=>{throw Error('timeout');})}),/could not be confirmed/);
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),'pending');
});

test('an eligible retry preserves the prior receipt and cannot consume another marker',async()=>{
  const pending=storage(),key=scanPaymentAttemptKey(order);
  const nextSignature=encode58(new Uint8Array(64).fill(8));
  pending.setItem(key,signature);
  const base={order,blockhash,simulated,storage:pending,stillCurrent:()=>true,previousSignature:signature};
  await assert.rejects(approveScanPayment({...base,previousSignature:nextSignature,
    provider:provider(wallet,()=>assert.fail('wrong attempt must not open'))}),/attempt changed/);
  await assert.rejects(approveScanPayment({...base,provider:provider(wallet,()=>{
    throw Object.assign(Error(),{code:4001});
  })}),/Payment cancelled/);
  assert.equal(pending.getItem(key),signature);
  assert.equal(await approveScanPayment({...base,provider:provider(wallet,async()=>({signature:nextSignature}))}),nextSignature);
  assert.equal(pending.getItem(key+':superseded:'+signature),signature);
  assert.equal(pending.getItem(key),nextSignature);
  await assert.rejects(approveScanPayment({...base,provider:provider(wallet,()=>assert.fail('no duplicate'))}),/attempt changed/);
});

test('the wallet is called synchronously, before any await or lock, and a second call cannot pay',async()=>{
  const events=[],pending=storage();let release;
  const locks={request:(name,work)=>{events.push('lock:'+name);return Promise.resolve().then(()=>work());}};
  const promise=approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,locks,
    provider:provider(wallet,tx=>{
      events.push('wallet');
      assert.equal(pending.getItem(scanPaymentAttemptKey(order)),'pending');
      assert.equal(tx.recentBlockhash,blockhash);
      return new Promise(resolve=>{release=()=>resolve({signature});});
    }),
  });
  events.push('returned');
  assert.deepEqual(events,['wallet','returned']);
  assert.equal(walletPaymentApproving(),true);
  let opened=0;
  await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:pending,stillCurrent:()=>true,
    provider:provider(wallet,()=>{opened++;return {signature};})}),/already have been submitted/);
  assert.equal(opened,0);
  release();
  assert.equal(await promise,signature);
  assert.equal(walletPaymentApproving(),false);
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),signature);
});

test('a live storage guard blocks another payer and an expired guard does not',async()=>{
  const key=scanPaymentAttemptKey(order);
  const live=storage();
  live.setItem(key+':guard',Date.now()+'.other-tab');
  let opened=0;
  await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:live,stillCurrent:()=>true,
    provider:provider(wallet,()=>{opened++;return {signature};})}),/already have been submitted/);
  assert.equal(opened,0);
  assert.equal(live.getItem(key),undefined);
  const stale=storage();
  stale.setItem(key+':guard',(Date.now()-120_000)+'.old');
  assert.equal(await approveScanPayment({order,blockhash,simulated,storage:stale,stillCurrent:()=>true,
    provider:provider(wallet,async()=>({signature}))}),signature);
  assert.equal(stale.getItem(key),signature);
  assert.equal(stale.getItem(key+':guard'),undefined);
});

test('wallet errors keep a bounded code without storing a provider message',async()=>{
  const pending=storage(),traces=storage();
  const nasty='Interrupted\n<script> '+ 'x'.repeat(400)+' https://rpc.example/secret?k=1';
  await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:pending,traceStorage:traces,stillCurrent:()=>true,
    provider:provider(wallet,()=>{throw Object.assign(Error(nasty),{code:4100});})}),error=>{
    assert.match(error.message,/^Payment could not be confirmed\. Check the saved payment and your wallet activity before trying again\./);
    assert.doesNotMatch(error.message,/Interrupted|x{12}/);
    assert.match(error.message,/\[wallet-error:4100\]$/);
    assert.equal(error.message.includes('https://'),false);
    assert.equal(error.message.includes('secret'),false);
    assert.equal(error.message.includes('\n'),false);
    assert.equal(error.message.includes('<script>'),false);
    assert.ok(error.message.length<360);
    return true;
  });
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),'pending');
  const trace=readScanPaymentTrace(traces);
  assert.equal(trace.step,'wallet-error:4100');
  assert.match(scanPaymentTraceText(trace),/wallet-error:4100/);
  await assert.rejects(approveScanPayment({order,blockhash,simulated,storage:storage(),traceStorage:traces,stillCurrent:()=>true,
    provider:provider(wallet,()=>{throw Object.assign(Error('User rejected the request.'),{code:4001});})}),/Payment cancelled in your wallet\. No payment was approved\. \[wallet-error:4001\]/);
  assert.equal(readScanPaymentTrace(traces).step,'wallet-error:4001');
  recordScanPaymentStep(traces,'blockhash-ok','should not replace the wallet error');
  assert.equal(readScanPaymentTrace(traces).step,'wallet-error:4001');
  recordScanPaymentStep(traces,'wallet-called');
  assert.equal(scanPaymentTraceText(readScanPaymentTrace(traces)),'The wallet prompt was opened. Check payment status before paying again. [wallet-called]');
  const now=1_700_000_000_000;
  assert.equal(freshScanBlockhash({blockhash,at:now},now+SCAN_BLOCKHASH_MAX_AGE_MS-1),blockhash);
  assert.equal(freshScanBlockhash({blockhash,at:now},now+SCAN_BLOCKHASH_MAX_AGE_MS),null);
  assert.equal(SCAN_BLOCKHASH_REFRESH_MS,30_000);
  assert.equal(SCAN_PAYMENT_TRACE_KEY,'pot-scan-payment-trace-v1');
  setWalletPaymentApproving(false);
});

test('scan approval requires the reviewed amount before opening the wallet',async()=>{
  const pending=storage();
  const prior={order,blockhash,storage:pending,stillCurrent:()=>true,provider:provider(wallet,()=>assert.fail('unexpected approval'))};
  await assert.rejects(approveScanPayment(prior),/No payment was sent/);
  await assert.rejects(approveScanPayment({...prior,simulated:unsigned({...order,lamports:order.lamports+1})}),/No payment was sent/);
  assert.equal(pending.getItem(scanPaymentAttemptKey(order)),undefined);
});

test('scan sign-only cancellation releases the attempt, but an uncertain relay keeps the signature for status recovery',async()=>{
  const payer=Keypair.generate(), invoice={...order,wallet:payer.publicKey.toBase58()};
  const pending=storage(), key=scanPaymentAttemptKey(invoice);
  let expected, submissions=0;
  const approving={
    order:invoice,blockhash,storage:pending,stillCurrent:()=>true,simulated:unsigned(invoice),
    provider:{publicKey:invoice.wallet,signTransaction(){throw Error('No connection to signer.');}},
    submit:async()=>{
      submissions++;
      assert.equal(pending.getItem(key),expected);
      throw Error('Lost relay response.');
    },
  };
  await assert.rejects(approveScanPayment(approving),error=>error.uncertain===false);
  assert.equal(pending.getItem(key),undefined);
  assert.equal(submissions,0);
  approving.provider.signTransaction=tx=>{
    tx.sign(payer);
    expected=encode58(tx.signature);
    return tx;
  };
  const full=storage();
  const save=full.setItem;
  full.setItem=(name,value)=>{
    if(name===key&&value!=='pending')throw Error('Storage unavailable');
    save(name,value);
  };
  await assert.rejects(approveScanPayment({...approving,storage:full}),error=>error.uncertain===false);
  assert.equal(full.getItem(key),undefined);
  assert.equal(submissions,0);
  await assert.rejects(approveScanPayment(approving),error=>error.uncertain===true&&error.signature===expected);
  assert.ok(expected);
  assert.equal(pending.getItem(key),expected);
  await assert.rejects(approveScanPayment(approving),/already have been submitted/);
  assert.equal(submissions,1);
});
