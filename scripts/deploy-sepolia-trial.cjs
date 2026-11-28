/**
 * Despliegue de prueba en Arbitrum Sepolia (421614). No sirve en Arbitrum One.
 * El LUSD real no existe en Sepolia: se despliega un ERC20 de mentira y un feed de mentira.
 * Esas sustituciones solo corren si chainId es 421614. Los cheques de 42161 no se tocan.
 *
 * Claves: .env.sepolia.keys.json (gitignored). Nunca se imprimen.
 * Uso: npx hardhat --config hardhat.config.cjs run scripts/deploy-sepolia-trial.cjs --network arbitrumSepolia
 */
const fs = require('fs');
const path = require('path');
const { ethers, network } = require('hardhat');
const { deploySovereign } = require('./deploySovereign.cjs');

const SAFE_SINGLETON = '0x41675C099F32341bf84BFc5382aF534df5C7461a';
const SAFE_FACTORY = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67';
const SAFE_FALLBACK = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99';

function loadKeys() {
  const file = path.join(__dirname, '..', '.env.sepolia.keys.json');
  if (!fs.existsSync(file)) {
    throw new Error('Falta .env.sepolia.keys.json con deployer y tres firmantes de prueba.');
  }
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byName = Object.fromEntries(rows.map((row) => [row.name, row]));
  for (const name of ['deployer', 'owner1', 'owner2', 'owner3']) {
    if (!byName[name]?.key) throw new Error(`Falta la clave de ${name}.`);
  }
  return byName;
}

async function deploySafe(deployer, owners) {
  const factory = new ethers.Contract(
    SAFE_FACTORY,
    [
      'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
      'event ProxyCreation(address proxy, address singleton)',
    ],
    deployer
  );
  const safe = new ethers.Interface([
    'function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)',
  ]);
  const initializer = safe.encodeFunctionData('setup', [
    owners,
    2,
    ethers.ZeroAddress,
    '0x',
    SAFE_FALLBACK,
    ethers.ZeroAddress,
    0,
    ethers.ZeroAddress,
  ]);
  const salt = BigInt(ethers.hexlify(ethers.randomBytes(8)));
  const tx = await factory.createProxyWithNonce(SAFE_SINGLETON, initializer, salt);
  const receipt = await tx.wait();
  const parsed = receipt.logs
    .map((log) => {
      try {
        return factory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((event) => event && event.name === 'ProxyCreation');
  const proxy = parsed ? parsed.args.proxy : null;
  if (!proxy) throw new Error('El factory del Safe no devolvió la dirección del proxy.');
  const live = new ethers.Contract(
    proxy,
    [
      'function getThreshold() view returns (uint256)',
      'function getOwners() view returns (address[])',
    ],
    deployer
  );
  const threshold = await live.getThreshold();
  const liveOwners = await live.getOwners();
  if (threshold !== 2n || liveOwners.length !== 3) {
    throw new Error('El Safe de prueba no quedó en 2 de 3.');
  }
  return { proxy, txHash: tx.hash };
}

async function main() {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (chainId === 42161) {
    throw new Error('Este script es solo de prueba. No se ejecuta en Arbitrum One.');
  }
  if (chainId !== 421614) {
    throw new Error(`Este script espera Arbitrum Sepolia (421614). Llegó ${chainId}.`);
  }
  const keys = loadKeys();
  const deployer = new ethers.Wallet(keys.deployer.key, ethers.provider);
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log('deployer', deployer.address);
  console.log('balance_wei', balance.toString());
  if (balance === 0n) {
    throw new Error(
      'El deployer no tiene ETH de prueba. Los faucets públicos no soltaron fondos sin captcha o login.'
    );
  }

  const Token = await ethers.getContractFactory('ERC20Mock', deployer);
  const token = await Token.deploy();
  await token.waitForDeployment();
  const Feed = await ethers.getContractFactory('MockV3Aggregator', deployer);
  const feed = await Feed.deploy(8, 0);
  await feed.waitForDeployment();
  const now = (await ethers.provider.getBlock('latest')).timestamp;
  await (await feed.setRound(1, 0, now - 7200, now - 7200, 1)).wait();

  const owners = [keys.owner1.address, keys.owner2.address, keys.owner3.address];
  const safe = await deploySafe(deployer, owners);
  const out = await deploySovereign({
    chainId,
    signer: deployer,
    founder: safe.proxy,
    admins: [safe.proxy, keys.owner2.address, keys.owner3.address],
    sequencerFeed: await feed.getAddress(),
    token: await token.getAddress(),
    confirmFounder: 'no',
  });

  const tokenAddr = await token.getAddress();
  await (await token.mint(deployer.address, ethers.parseEther('1000'))).wait();
  await (
    await token.connect(deployer).approve(await out.credit.getAddress(), ethers.MaxUint256)
  ).wait();
  const deposit = await out.credit
    .connect(deployer)
    .depositarLiquidez(tokenAddr, ethers.parseEther('100'));
  await deposit.wait();

  console.log(
    JSON.stringify(
      {
        chainId,
        note: 'LUSD y feed son mocks. El cheque de fundador-contrato de 42161 no se relajó: esta red es 421614.',
        timeWarp:
          'Sepolia no permite adelantar el reloj. La liquidación a 48 h y la quita a 30 días se probaron en Hardhat y Forge, no aquí.',
        deployer: deployer.address,
        safe: safe.proxy,
        safeTx: safe.txHash,
        token: tokenAddr,
        tokenTx: token.deploymentTransaction().hash,
        feed: await feed.getAddress(),
        feedTx: feed.deploymentTransaction().hash,
        credit: await out.credit.getAddress(),
        fama: await out.fama.getAddress(),
        reserva: await out.reserva.getAddress(),
        alta: await out.alta.getAddress(),
        apk: await out.apk.getAddress(),
        depositTx: deposit.hash,
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = { deploySafe };
void network;
