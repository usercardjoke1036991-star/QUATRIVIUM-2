const { expect } = require('chai');
const { ethers } = require('hardhat');
const {
  deployProtocol,
  seedPool,
  registerAndFund,
  drainToken,
  expectAmt,
} = require('./helpers.cjs');

async function advanceCooldown() {
  await ethers.provider.send('evm_increaseTime', [48 * 60 * 60]);
  await ethers.provider.send('evm_mine');
}

async function enableFounderBorrow(token, contract, owner) {
  expect(await contract.humanosVerificados(owner.address)).to.equal(true);
  const fama = await ethers.getContractAt('QuatriviumFamaCaja', await contract.famaHermano());
  const alta = await ethers.getContractAt('QuatriviumAlta', await fama.alta());
  if (await alta.registroHecho(owner.address)) return;
  await token.mint(owner.address, ethers.parseUnits('4', 18));
  await token.connect(owner).approve(await alta.getAddress(), ethers.MaxUint256);
  await alta.connect(owner).pagarRegistro();
}

describe('QuatriviumCredit - Morosity', function () {
  it('does not stack reputation penalties if marcarMorosoSiVencido is called twice', async () => {
    const { token, contract, owner, user, extra, tokenAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    await drainToken(token, user, extra);

    const info = await contract.usuarios(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');

    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect(await contract.esMoroso(user.address)).to.equal(true);
    expect(await contract.reputacion(user.address)).to.equal(100n);

    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
  });

  it('marks mora on due date without pulling allowance', async () => {
    const { token, contract, owner, user, tokenAddr, contractAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const before = await token.balanceOf(user.address);
    const info = await contract.usuarios(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');

    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.usuarios(user.address).then((u) => u.montoActivo)).to.equal(
      ethers.parseUnits('1', 18)
    );
    expect(await contract.esMoroso(user.address)).to.equal(true);
    expect(await token.balanceOf(user.address)).to.equal(before);
    const cash = await token.balanceOf(contractAddr);
    const outstanding = await contract.outstandingLoans(tokenAddr);
    const liquidity = await contract.totalLiquidity(tokenAddr);
    const fondo = await contract.fondoSeguro(tokenAddr);
    expect(cash + outstanding).to.equal(liquidity + fondo);
  });

  it('keeps earnings during the grace month then freezes them and burns 10 reputation per level per day', async () => {
    const { token, contract, owner, user, extra, tokenAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    await drainToken(token, user, extra);

    const info = await contract.usuarios(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');
    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.dispersionCongelada(user.address)).to.equal(false);
    expect(await contract.reputacion(user.address)).to.equal(100n);

    await ethers.provider.send('evm_increaseTime', [30 * 24 * 3600 + 3 * 24 * 3600]);
    await ethers.provider.send('evm_mine');
    await contract.marcarMorosoSiVencido(user.address);
    // 3 días × 10 × nivel 1, más la quita fija de 200. Parte de 100, así que queda en 0.
    expect(await contract.reputacion(user.address)).to.equal(0n);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(230n);
    expect(await contract.esMoroso(user.address)).to.equal(true);
    expect(await contract.dispersionCongelada(user.address)).to.equal(true);
  });

  it('sends the delinquent referral cut to the pool after the grace month', async () => {
    const { token, contract, owner, user, extra: padre, tokenAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '2000');
    await registerAndFund(token, contract, padre);
    await registerAndFund(token, contract, user, '20', padre.address);
    await contract.connect(padre).solicitarPrestamo(tokenAddr, 0);
    await drainToken(token, padre, owner);

    const info = await contract.usuarios(padre.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');
    await contract.marcarMorosoSiVencido(padre.address);
    await ethers.provider.send('evm_increaseTime', [31 * 24 * 3600]);
    await ethers.provider.send('evm_mine');
    await contract.marcarMorosoSiVencido(padre.address);
    expect(await contract.dispersionCongelada(padre.address)).to.equal(true);

    const padreBefore = await token.balanceOf(padre.address);
    const liqBefore = await contract.totalLiquidity(tokenAddr);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const debt = await contract.obtenerDeuda(user.address);
    await contract.connect(user).pagarPrestamo(tokenAddr, debt.total);

    expectAmt((await token.balanceOf(padre.address)) - padreBefore, 0n);
    expect((await contract.totalLiquidity(tokenAddr)) - liqBefore).to.be.gt(0n);
  });

  it('records delinquency when a late repayment is made without a prior keeper call', async () => {
    const { token, contract, owner, user, tokenAddr, contractAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);

    const info = await contract.usuarios(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');

    const lateDebt = await contract.obtenerDeuda(user.address);
    await token.mint(user.address, lateDebt.total);
    await token.connect(user).approve(contractAddr, ethers.MaxUint256);
    await contract.connect(user).pagarPrestamo(tokenAddr, lateDebt.total);

    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect((await contract.obtenerProgresoUsuario(user.address)).solicitudesCompletadas).to.equal(
      0n
    );
  });

  it('marks the founder delinquent like any other unpaid loan', async () => {
    const { token, contract, owner, extra, tokenAddr, contractAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await enableFounderBorrow(token, contract, owner);
    await contract.connect(owner).solicitarPrestamo(tokenAddr, 0);
    await drainToken(token, owner, extra);

    const info = await contract.usuarios(owner.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [Number(info.vencimiento) + 10]);
    await ethers.provider.send('evm_mine');

    const liqBefore = await contract.totalLiquidity(tokenAddr);
    await contract.marcarMorosoSiVencido(owner.address);

    expect(await contract.esMoroso(owner.address)).to.equal(true);
    expect((await contract.usuarios(owner.address)).montoActivo).to.equal(
      ethers.parseUnits('1', 18)
    );
    expect(await contract.totalLiquidity(tokenAddr)).to.equal(liqBefore);
    await expect(
      contract.connect(owner).solicitarPrestamo(tokenAddr, 0)
    ).to.be.revertedWithoutReason();
    const cash = await token.balanceOf(contractAddr);
    const outstanding = await contract.outstandingLoans(tokenAddr);
    const liquidity = await contract.totalLiquidity(tokenAddr);
    const fondo = await contract.fondoSeguro(tokenAddr);
    expect(cash + outstanding).to.equal(liquidity + fondo);
  });

  it('does not waive the founder 48h wait between loans', async () => {
    const { token, contract, owner, tokenAddr, contractAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await enableFounderBorrow(token, contract, owner);
    await contract.connect(owner).solicitarPrestamo(tokenAddr, 0);
    const debt = await contract.obtenerDeuda(owner.address);
    await contract.connect(owner).pagarPrestamo(tokenAddr, debt.total);
    const progreso = await contract.obtenerProgresoUsuario(owner.address);
    expect(progreso[2]).to.be.gt(0n);
    await expect(
      contract.connect(owner).solicitarPrestamo(tokenAddr, 0)
    ).to.be.revertedWithoutReason();
    await advanceCooldown();
    await expect(contract.connect(owner).solicitarPrestamo(tokenAddr, 0)).to.not.be.reverted;
    expect(await token.balanceOf(contractAddr)).to.be.gt(0n);
  });

  it('does not cut reputation at the 48h liquidation and cuts the flat penalty once after 30 days', async () => {
    const { token, contract, owner, user, extra, tokenAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    let debt = await contract.obtenerDeuda(user.address);
    await contract.connect(user).pagarPrestamo(tokenAddr, debt.total);
    expect(await contract.reputacion(user.address)).to.equal(200n);
    await advanceCooldown();
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const info = await contract.usuarios(user.address);
    const due = Number(info.vencimiento);
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 48 * 3600 + 1]);
    await ethers.provider.send('evm_mine');
    await contract.connect(extra).liquidate(user.address, tokenAddr);
    expect(await contract.reputacion(user.address)).to.equal(200n);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(0n);
    await expect(contract.connect(extra).liquidate(user.address, tokenAddr)).to.be.reverted;
    expect(await contract.reputacion(user.address)).to.equal(200n);

    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 30 * 24 * 3600]);
    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.reputacion(user.address)).to.equal(200n);

    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 30 * 24 * 3600 + 1]);
    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.reputacion(user.address)).to.equal(0n);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(200n);
    await contract.marcarMorosoSiVencido(user.address);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(200n);
    expect(await contract.esMoroso(user.address)).to.equal(true);
    await expect(contract.connect(user).solicitarPrestamo(tokenAddr, 0)).to.be.reverted;
  });

  it('applies the flat penalty on the first liquidation after day 30 without a prior mora mark', async () => {
    const { token, contract, owner, user, extra, tokenAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const due = Number((await contract.usuarios(user.address)).vencimiento);
    expect(await contract.esMoroso(user.address)).to.equal(false);
    expect(await contract.reputacion(user.address)).to.equal(100n);
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 30 * 24 * 3600 + 1]);
    await contract.connect(extra).liquidate(user.address, tokenAddr);
    expect(await contract.esMoroso(user.address)).to.equal(true);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect(await contract.reputacion(user.address)).to.equal(0n);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(200n);
    expect((await contract.obtenerProgresoUsuario(user.address))[0]).to.equal(1n);
    await expect(contract.connect(extra).liquidate(user.address, tokenAddr)).to.be.reverted;
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(200n);
  });

  it('skips the flat reputation penalty when the debt is repaid before day 30', async () => {
    const { token, contract, owner, user, extra, tokenAddr, contractAddr } = await deployProtocol();
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const info = await contract.usuarios(user.address);
    const due = Number(info.vencimiento);
    const rep = await contract.reputacion(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 48 * 3600 + 1]);
    await ethers.provider.send('evm_mine');
    await contract.connect(extra).liquidate(user.address, tokenAddr);
    const debt = await contract.obtenerDeuda(user.address);
    await token.mint(user.address, debt.total);
    await token.connect(user).approve(contractAddr, ethers.MaxUint256);
    await contract.connect(user).pagarPrestamo(tokenAddr, debt.total);
    expect(await contract.reputacion(user.address)).to.equal(rep);
    expect(await contract.esMoroso(user.address)).to.equal(false);
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 40 * 24 * 3600]);
    await ethers.provider.send('evm_mine');
    expect(await contract.reputacion(user.address)).to.equal(rep);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(0n);
  });

  async function prestarNivel(harness, nivel) {
    const { token, contract, owner, user, tokenAddr, contractAddr } = await deployProtocol({
      harness,
    });
    await seedPool(token, contract, owner, '500');
    await registerAndFund(token, contract, user);
    if (nivel > 1) await contract.forceNivel(user.address, nivel);
    await contract.connect(user).solicitarPrestamo(tokenAddr, 0);
    const due = Number((await contract.usuarios(user.address)).vencimiento);
    const progreso = await contract.obtenerProgresoUsuario(user.address);
    return { token, contract, user, tokenAddr, contractAddr, due, nivel: progreso[0] };
  }

  it('paying in full on day 45 without a prior mark takes 200 plus 150 per level', async () => {
    const { token, contract, user, tokenAddr, contractAddr, due, nivel } = await prestarNivel(
      true,
      4
    );
    expect(nivel).to.equal(4n);
    expect(await contract.esMoroso(user.address)).to.equal(false);
    const antes = await contract.reputacion(user.address);
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 45 * 24 * 3600]);
    const debt = await contract.obtenerDeuda(user.address);
    await token.mint(user.address, debt.total);
    await token.connect(user).approve(contractAddr, ethers.MaxUint256);
    await contract.connect(user).pagarPrestamo(tokenAddr, debt.total);
    const quita = 200n + 150n * nivel;
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(quita);
    expect(await contract.reputacion(user.address)).to.equal(antes > quita ? antes - quita : 0n);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect(await contract.esMoroso(user.address)).to.equal(false);
  });

  it('marking mora on day 45 before repayment charges the same total once', async () => {
    const { token, contract, user, tokenAddr, contractAddr, due, nivel } = await prestarNivel(
      true,
      4
    );
    await ethers.provider.send('evm_setNextBlockTimestamp', [due + 45 * 24 * 3600]);
    await contract.marcarMorosoSiVencido(user.address);
    const quita = 200n + 150n * nivel;
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(quita);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect(await contract.esMoroso(user.address)).to.equal(true);
    const debt = await contract.obtenerDeuda(user.address);
    await token.mint(user.address, debt.total);
    await token.connect(user).approve(contractAddr, ethers.MaxUint256);
    await contract.connect(user).pagarPrestamo(tokenAddr, debt.total);
    expect(await contract.penalizacionesAcumuladas(user.address)).to.equal(quita);
    expect(await contract.prestamosMorosos(user.address)).to.equal(1n);
    expect(await contract.esMoroso(user.address)).to.equal(false);
  });
});
