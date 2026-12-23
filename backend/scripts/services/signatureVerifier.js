"use strict";
/**
 * [TR] SIWE imza doğrulaması: EOA (EIP-191), sayaç-dışı Smart Wallet (ERC-6492) ve kontrat cüzdan (EIP-1271).
 * [EN] SIWE signature verification: EOA (EIP-191), counterfactual smart wallet (ERC-6492), contract wallet (EIP-1271).
 */
const { ethers } = require("ethers");
const logger = require("../utils/logger");

const ERC6492_MAGIC_SUFFIX = "6492649264926492649264926492649264926492649264926492649264926492";
// [TR] ABI kodlu bytes4 dönüşünün TAMAMI: sihirli değer + 28 sıfır bayt. Ön ek kontrolü, calldata'yı yankılayan
//      (selector'ı 0x1626ba7e) her kontratı "geçerli imza" sayardı.
// [EN] The whole ABI-encoded bytes4 word; a prefix check would accept any contract echoing its calldata.
const EIP1271_MAGIC_WORD = `0x1626ba7e${"0".repeat(56)}`;
// [TR] RPC'ye giden (kontrat cüzdan) doğrulamalar için süreç içi eşzamanlılık sınırı.
// [EN] In-process concurrency cap for the RPC-backed (contract wallet) verification path.
const MAX_CONCURRENT_CONTRACT_VERIFICATIONS = 4;
let activeContractVerifications = 0;

// [TR] ERC-6492 ValidateSigOffchain (UniversalSigValidator) deployless bytecode'u.
// [EN] ERC-6492 deployless validator. Copied verbatim from viem 2.48.8 (MIT License, (c) weth, LLC),
//      _esm/constants/contracts.js, `erc6492SignatureValidatorByteCode`.
const ERC6492_VALIDATOR_BYTECODE =
  "0x608060405234801561001057600080fd5b5060405161069438038061069483398101604081905261002f9161051e565b600061003c848484610048565b9050806000526001601ff35b60007f64926492649264926492649264926492649264926492649264926492649264926100748361040c565b036101e7576000606080848060200190518101906100929190610577565b60405192955090935091506000906001600160a01b038516906100b69085906105dd565b6000604051808303816000865af19150503d80600081146100f3576040519150601f19603f3d011682016040523d82523d6000602084013e6100f8565b606091505b50509050876001600160a01b03163b60000361016057806101605760405162461bcd60e51b815260206004820152601e60248201527f5369676e617475726556616c696461746f723a206465706c6f796d656e74000060448201526064015b60405180910390fd5b604051630b135d3f60e11b808252906001600160a01b038a1690631626ba7e90610190908b9087906004016105f9565b602060405180830381865afa1580156101ad573d6000803e3d6000fd5b505050506040513d601f19601f820116820180604052508101906101d19190610633565b6001600160e01b03191614945050505050610405565b6001600160a01b0384163b1561027a57604051630b135d3f60e11b808252906001600160a01b03861690631626ba7e9061022790879087906004016105f9565b602060405180830381865afa158015610244573d6000803e3d6000fd5b505050506040513d601f19601f820116820180604052508101906102689190610633565b6001600160e01b031916149050610405565b81516041146102df5760405162461bcd60e51b815260206004820152603a602482015260008051602061067483398151915260448201527f3a20696e76616c6964207369676e6174757265206c656e6774680000000000006064820152608401610157565b6102e7610425565b5060208201516040808401518451859392600091859190811061030c5761030c61065d565b016020015160f81c9050601b811480159061032b57508060ff16601c14155b1561038c5760405162461bcd60e51b815260206004820152603b602482015260008051602061067483398151915260448201527f3a20696e76616c6964207369676e617475726520762076616c756500000000006064820152608401610157565b60408051600081526020810180835289905260ff83169181019190915260608101849052608081018390526001600160a01b0389169060019060a0016020604051602081039080840390855afa1580156103ea573d6000803e3d6000fd5b505050602060405103516001600160a01b0316149450505050505b9392505050565b600060208251101561041d57600080fd5b508051015190565b60405180606001604052806003906020820280368337509192915050565b6001600160a01b038116811461045857600080fd5b50565b634e487b7160e01b600052604160045260246000fd5b60005b8381101561048c578181015183820152602001610474565b50506000910152565b600082601f8301126104a657600080fd5b81516001600160401b038111156104bf576104bf61045b565b604051601f8201601f19908116603f011681016001600160401b03811182821017156104ed576104ed61045b565b60405281815283820160200185101561050557600080fd5b610516826020830160208701610471565b949350505050565b60008060006060848603121561053357600080fd5b835161053e81610443565b6020850151604086015191945092506001600160401b0381111561056157600080fd5b61056d86828701610495565b9150509250925092565b60008060006060848603121561058c57600080fd5b835161059781610443565b60208501519093506001600160401b038111156105b357600080fd5b6105bf86828701610495565b604086015190935090506001600160401b0381111561056157600080fd5b600082516105ef818460208701610471565b9190910192915050565b828152604060208201526000825180604084015261061e816060850160208701610471565b601f01601f1916919091016060019392505050565b60006020828403121561064557600080fd5b81516001600160e01b03198116811461040557600080fd5b634e487b7160e01b600052603260045260246000fdfe5369676e617475726556616c696461746f72237265636f7665725369676e6572";

/** [TR] RPC erişilemedi: imza geçersiz DEĞİL, doğrulanamadı (route 503 döner). */
class SignatureVerifierUnavailableError extends Error {
  constructor(cause) {
    super("İmza doğrulama RPC çağrısı başarısız.");
    this.name = "SignatureVerifierUnavailableError";
    this.isVerifierUnavailable = true;
    // [TR] ethers'ın uzun mesajı calldata (imza) içerir; yalnız kısa alanlar saklanır.
    this.rpcCode = cause?.code;
    this.rpcMessage = String(cause?.shortMessage || cause?.message || "").slice(0, 200);
  }
}

// [TR] ethers her eth_call JSON-RPC hatasını CALL_EXCEPTION yapar; yalnız gerçek EVM yürütme hatası "geçersiz imza"dır.
function _isExecutionRevert(err) {
  if (err?.code !== "CALL_EXCEPTION") return false;
  if (typeof err.data === "string" && err.data.length > 2) return true;
  return /revert|out of gas|invalid opcode|invalid jump/i.test(String(err.info?.error?.message || ""));
}

async function _rpc(operation) {
  try {
    return await operation();
  } catch (err) {
    if (_isExecutionRevert(err)) return null;
    throw new SignatureVerifierUnavailableError(err);
  }
}

// [TR] Paylaşılan provider; kurmak RPC çağrısı yapmaz. URL yoksa/bozuksa yalnız EOA yolu çalışır.
function getSignatureProvider() {
  try {
    return require("./rpcProvider").getSharedProvider();
  } catch (err) {
    logger.debug?.(`[Auth] İmza doğrulama için RPC provider yok: ${err.message}`);
    return undefined;
  }
}

/**
 * @param {{ address: string, message: string, signature: string, provider?: object }} params
 * @returns {Promise<boolean>}
 * @throws {SignatureVerifierUnavailableError} RPC gerektiren yolda çağrı başarısızsa ya da eşzamanlılık
 *         sınırı doluysa. İstisna: 65 baytlık imzada getCode hatası "geçersiz imza"dır (false).
 */
async function verifySiweSignature({ address, message, signature, provider }) {
  if (!ethers.isAddress(address) || !ethers.isHexString(signature) || signature.length % 2 !== 0) return false;
  const is6492 = signature.toLowerCase().endsWith(ERC6492_MAGIC_SUFFIX);

  // 65 bayt: EOA yolu, RPC yok.
  if (signature.length === 132) {
    try {
      if (ethers.verifyMessage(message, signature).toLowerCase() === address.toLowerCase()) return true;
    } catch {
      // ecrecover edilemeyen imza: kontrat cüzdan yoluna devam.
    }
  }

  if (!provider) {
    logger.warn(`[Auth] RPC provider yok: ${is6492 ? "ERC-6492" : "EIP-1271"} imzası doğrulanamaz, reddedildi.`);
    return false;
  }

  if (activeContractVerifications >= MAX_CONCURRENT_CONTRACT_VERIFICATIONS) {
    throw new SignatureVerifierUnavailableError(new Error("contract wallet verification concurrency limit"));
  }
  activeContractVerifications += 1;
  try {
    return await _verifyContractWallet({ address, message, signature, provider, is6492 });
  } finally {
    activeContractVerifications -= 1;
  }
}

async function _verifyContractWallet({ address, message, signature, provider, is6492 }) {
  const hash = ethers.hashMessage(message);

  if (is6492) {
    const args = ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "bytes32", "bytes"],
      [address, hash, signature]
    );
    // `to` yok: constructor eth_call içinde çalışır, zincire bir şey yazılmaz.
    const result = await _rpc(() => provider.call({ data: ethers.concat([ERC6492_VALIDATOR_BYTECODE, args]) }));
    return result === "0x01";
  }

  let code;
  try {
    code = await _rpc(() => provider.getCode(address));
  } catch (err) {
    // [TR] 65 baytlık, ecrecover'da tutmayan imza çoğunlukla yanlış EOA imzasıdır: kesinti değil, 401.
    // [EN] A 65-byte signature that failed ecrecover is most likely a wrong EOA signature: reject, not 503.
    if (signature.length !== 132) throw err;
    logger.warn(`[Auth] getCode okunamadı; 65 baytlık imza reddedildi: ${err.rpcCode || "?"}`);
    return false;
  }
  if (!code || code === "0x") return false;

  const data = new ethers.Interface([
    "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
  ]).encodeFunctionData("isValidSignature", [hash, signature]);
  // [TR] enableCcipRead VERİLMEZ: kullanıcı seçimli kontrat sunucuya dış URL çektiremez.
  const result = await _rpc(() => provider.call({ to: address, data }));
  return typeof result === "string" && result.toLowerCase() === EIP1271_MAGIC_WORD;
}

module.exports = {
  verifySiweSignature,
  getSignatureProvider,
  SignatureVerifierUnavailableError,
  ERC6492_VALIDATOR_BYTECODE,
  ERC6492_MAGIC_SUFFIX,
};
