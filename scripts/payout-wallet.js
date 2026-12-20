// Makes a NEW TON wallet to pay agents and masters from. Run it once on your own computer:  npm install  then  npm run payout-wallet
// It prints 24 secret words and the wallet address. Write the words down somewhere safe, put them in Render as PAYOUT_MNEMONIC (never in the code, never in git),
// and send the first TON to the address. Use this wallet for payouts only: nothing else should ever be sent from it.
import { mnemonicNew, mnemonicToPrivateKey } from '@ton/crypto';
import { WalletContractV4, WalletContractV5R1 } from '@ton/ton';

const words = await mnemonicNew(24);
const { publicKey } = await mnemonicToPrivateKey(words);
const v5 = WalletContractV5R1.create({ workchain: 0, publicKey }), v4 = WalletContractV4.create({ workchain: 0, publicKey });
console.log('\nPAYOUT_MNEMONIC (24 secret words, keep them private):\n\n' + words.join(' ') + '\n');
console.log('Payout wallet address (send TON here):\n' + v5.address.toString({ urlSafe: true, bounceable: false }) + '   (default, PAYOUT_WALLET=v5r1)');
console.log('Same words as a v4r2 wallet (only if you set PAYOUT_WALLET=v4r2):\n' + v4.address.toString({ urlSafe: true, bounceable: false }) + '\n');
console.log('Anyone who has the 24 words can take everything in this wallet. Keep only a few days of payouts in it.\n');
