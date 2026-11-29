import AsyncStorage from '@react-native-async-storage/async-storage';
import { Contract, formatEther, formatUnits, isAddress } from 'ethers';
import { useEffect, useState, useCallback, useRef } from 'react';
import { CONTRACT_ABI, ERC20_ABI, getContractAddress } from '../constants/contractConfig';
import { getRealDonationWallet } from '../constants/deployedAddresses';
import {
  assertTrustedRpc,
  isContractConfigured,
  isDemoAccount,
  NETWORK_CONFIG,
  publicRpcList,
  subscribeRuntimeMode,
} from '../constants/rpcConfig';
import { canHydrateCreditStatus } from '../utils/creditGates';
import { getTokenMeta, isOfficialWorldToken, type Token } from '../constants/tokens';
import {
  LOAN_TIERS,
  MAX_LOAN_LEVEL,
  ONCHAIN_TIER_SCAN,
  overlayOnChainTier,
  requiredCountForLiveLevel,
  visibleLoanTiers,
  type LoanTier,
} from '../constants/loanTiers';
import { decodeAdminCalldata, type OpenAdminProposal } from '../utils/adminProposal';
import { asWeiString, QuatriviumCreditService } from '../services/quatriviumCreditService';
import { REFERRAL_BONUS_THRESHOLD, REFERRAL_REPUTATION_POINTS } from '../constants/reputation';
import { esperaParaVolverAPedir } from '../utils/creditCooldown';
import { agreedBalance, agreedCallData } from '../utils/broadcastRpc';
import { readLoanFullyPaidAt } from '../utils/loanPaidMark';

const logErr = __DEV__ ? console.log.bind(console) : () => {};
const logWarn = __DEV__ ? console.warn.bind(console) : () => {};

/** El fondo mostrado es la liquidez contable menos préstamos aún abiertos. La deuda ya dada por perdida no está en ninguno de los dos. */
function poolFigures(
  nav: bigint,
  outstanding: bigint | null,
  decimals: number
): { poolBalance: string; poolOutstanding?: string; poolCash?: string } {
  const poolBalance = Number(formatUnits(nav, decimals)).toFixed(2);
  if (outstanding === null) return { poolBalance };
  const cash = nav > outstanding ? nav - outstanding : 0n;
  return {
    poolBalance,
    poolOutstanding: Number(formatUnits(outstanding, decimals)).toFixed(2),
    poolCash: Number(formatUnits(cash, decimals)).toFixed(2),
  };
}

function creditStatusKey(wallet: string): string {
  return `quatrivium.creditStatus.${NETWORK_CONFIG.chainId}.${getContractAddress().toLowerCase()}.${wallet.toLowerCase()}`;
}

function persistCreditStatus(wallet: string, isRegistered: boolean, hasActiveLoan: boolean) {
  AsyncStorage.setItem(
    creditStatusKey(wallet),
    JSON.stringify({
      isRegistered,
      hasActiveLoan,
      contract: getContractAddress().toLowerCase(),
    })
  ).catch(() => {});
}

export type { Token, LoanTier };

export interface UserBalances {
  bnbBalance: string;
  tokenBalance: string;
  poolBalance: string;
  poolOutstanding: string;
  poolCash: string;
  lpBalance: string;
  moneyUnconfirmed: boolean;
}

export interface ActiveLoan {
  tierId: number;
  principalWei: string;
  totalDueWei: string;
  totalDueLabel: string;
  remainingWei: string;
  cuotaWei: string;
  cuotaLabel: string;
  remainingLabel: string;
  cuotasPagadas: number;
  cuotasTotales: number;
  proximaCuota: number;
  token: string;
  tokenSymbol: string;
  vencimiento: number;
}

export interface UserInfo {
  hasActiveLoan: boolean;
  moneyUnconfirmed: boolean;
  isRegistered: boolean;
  isTokenSupported: boolean;
  reputation: number;
  networkPoints: number;
  networkBonusesPaid: number;
  networkBonusThreshold: number;
  referralPoints: number;
  isDelinquent: boolean;
  creditHistory: {
    paidOnTime: number;
    missedLoans: number;
    penalties: number;
  };
  userProgress: {
    nivelActual: number;
    solicitudesCompletadas: number;
    ultimoPrestamoTimestamp: number;
    /** Segundos del pedido o del pago que cerró el crédito, el que sea más reciente. */
    cooldownAncla: number;
    cooldownRestante: number;
    bonusPending: number;
    nextMilestone: number;
    lastHito: number;
  };
  donatedUsd: number;
  altaPagada: boolean;
  famaCaja: number;
  famaRed: number;
  famaRacha: number;
  famaCanjeada: number;
  famaRedCanjeada: number;
  famaDisponible: number;
  famaRedDisponible: number;
  racha: {
    dias: number;
    diasMax: number;
    famaDias: number;
    hitoCobrado: number;
    siguienteHito: number;
    bonoPendienteUsd: number;
    graciaVigente: boolean;
  };
  maxLoanLevel: number;
  canClaimHitos: boolean;
  canDonate: boolean;
  canCanjearFama: boolean;
  canRacha: boolean;
  canPagarVerificacion: boolean;
  isOwner: boolean;
  isAdmin: boolean;
  paused: boolean;
  curveRateBps: number;
  kycDeclarado: boolean;
  identityBound: boolean;
  deviceHash: string;
  deviceMatches: boolean;
  identidadExigida: boolean;
  adminRoster: string[];
  requiredConfirmations: number;
  proposalCount: number;
  openProposal: OpenAdminProposal | null;
  founderAddress: string;
  ownerAddress: string;
  attesterAddress: string;
  activeLoan: ActiveLoan | null;
  referral: {
    padre: string;
    fundador: string;
    isFundador: boolean;
    bonoActivacionCobrado: boolean;
    royaltiesCongeladas: boolean;
  };
}

const kycDeclaredListeners = new Set<() => void>();

export function publishKycDeclared() {
  kycDeclaredListeners.forEach((fn) => fn());
}

function subscribeKycDeclared(listener: () => void) {
  kycDeclaredListeners.add(listener);
  return () => {
    kycDeclaredListeners.delete(listener);
  };
}

const EMPTY_BALANCES: UserBalances = {
  bnbBalance: '0.00',
  tokenBalance: '0.00',
  poolBalance: '0.00',
  poolOutstanding: '0.00',
  poolCash: '0.00',
  lpBalance: '0.00',
  moneyUnconfirmed: false,
};

const EMPTY_USER_INFO: UserInfo = {
  hasActiveLoan: false,
  moneyUnconfirmed: false,
  isRegistered: false,
  isTokenSupported: false,
  reputation: 0,
  networkPoints: 0,
  networkBonusesPaid: 0,
  networkBonusThreshold: REFERRAL_BONUS_THRESHOLD,
  referralPoints: REFERRAL_REPUTATION_POINTS,
  isDelinquent: false,
  creditHistory: { paidOnTime: 0, missedLoans: 0, penalties: 0 },
  userProgress: {
    nivelActual: 1,
    solicitudesCompletadas: 0,
    ultimoPrestamoTimestamp: 0,
    cooldownAncla: 0,
    cooldownRestante: 0,
    bonusPending: 0,
    nextMilestone: 100,
    lastHito: 0,
  },
  donatedUsd: 0,
  altaPagada: false,
  famaCaja: 0,
  famaRed: 0,
  famaRacha: 0,
  famaCanjeada: 0,
  famaRedCanjeada: 0,
  famaDisponible: 0,
  famaRedDisponible: 0,
  racha: {
    dias: 0,
    diasMax: 0,
    famaDias: 0,
    hitoCobrado: 0,
    siguienteHito: 0,
    bonoPendienteUsd: 0,
    graciaVigente: false,
  },
  maxLoanLevel: MAX_LOAN_LEVEL,
  canClaimHitos: false,
  canDonate: false,
  canCanjearFama: false,
  canRacha: false,
  canPagarVerificacion: false,
  isOwner: false,
  isAdmin: false,
  paused: false,
  curveRateBps: 0,
  kycDeclarado: false,
  identityBound: false,
  deviceHash: '',
  deviceMatches: true,
  identidadExigida: false,
  adminRoster: [],
  requiredConfirmations: 1,
  proposalCount: 0,
  openProposal: null,
  founderAddress: '',
  ownerAddress: '',
  attesterAddress: '',
  activeLoan: null,
  referral: {
    padre: '',
    fundador: '',
    isFundador: false,
    bonoActivacionCobrado: false,
    royaltiesCongeladas: false,
  },
};

function formatDue(amountWei: bigint, decimals: number, symbol: string): string {
  const formatted = Number(formatUnits(amountWei, decimals)).toFixed(4);
  return `${formatted} ${symbol}`;
}

async function agreedUint(
  contract: Contract,
  method: string,
  args: readonly unknown[]
): Promise<{ kind: 'value'; value: bigint } | { kind: 'mismatch' } | { kind: 'unavailable' }> {
  const data = contract.interface.encodeFunctionData(method, [...args]);
  const to = await contract.getAddress();
  const agreed = await agreedCallData(publicRpcList(), to, data);
  if (agreed.kind !== 'value') return agreed;
  const decoded = contract.interface.decodeFunctionResult(method, agreed.value);
  return { kind: 'value', value: BigInt(decoded[0]) };
}

export const useWeb3Balances = (walletAddress: string, selectedToken: Token) => {
  const [balances, setBalances] = useState<UserBalances>(EMPTY_BALANCES);
  const [userInfo, setUserInfo] = useState<UserInfo>(EMPTY_USER_INFO);
  const [loanTiers, setLoanTiers] = useState<LoanTier[]>(() => visibleLoanTiers(MAX_LOAN_LEVEL));
  const [isLoading, setIsLoading] = useState(true);
  const [gatesReady, setGatesReady] = useState(false);
  const [registrationKnown, setRegistrationKnown] = useState(false);
  const [loanReadsReady, setLoanReadsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchGen = useRef(0);
  const chainStatusReadyRef = useRef(false);
  const onChainTiersReadyRef = useRef(false);
  const tokenAddress = selectedToken.address;
  const tokenDecimals = selectedToken.decimals;

  const fetchBalances = useCallback(
    async (opts?: { silent?: boolean }) => {
      const gen = ++fetchGen.current;
      const live = () => gen === fetchGen.current;
      let moneyUnconfirmed = false;

      if (!opts?.silent) {
        setIsLoading(true);
        setLoanReadsReady(false);
      }
      setError(null);
      let accountKnown = !walletAddress || !isAddress(walletAddress);
      let loanReadsSettled = false;

      try {
        const provider = await assertTrustedRpc();
        if (!live()) return;
        let decimals = tokenDecimals;
        const tokenContract = new Contract(tokenAddress, ERC20_ABI, provider);
        try {
          decimals = Number(await tokenContract.decimals());
        } catch {
          // usar decimales configurados
        }

        let poolRead: { poolBalance: string; poolOutstanding?: string; poolCash?: string } | null =
          null;
        let isTokenSupported = false;
        let curveRateRead: number | null = null;
        if (isContractConfigured()) {
          try {
            const creditContract = new Contract(getContractAddress(), CONTRACT_ABI, provider);
            try {
              isTokenSupported = Boolean(await creditContract.supportedToken(tokenAddress));
            } catch {
              isTokenSupported = isOfficialWorldToken(tokenAddress);
            }
            try {
              curveRateRead = Number(await creditContract.obtenerTasaInteresActual(tokenAddress));
            } catch {
              curveRateRead = null;
            }
            try {
              const navRead = await agreedUint(creditContract, 'totalLiquidity', [tokenAddress]);
              const outRead = await agreedUint(creditContract, 'outstandingLoans', [tokenAddress]);
              if (navRead.kind === 'mismatch' || outRead.kind === 'mismatch') {
                moneyUnconfirmed = true;
                poolRead = { poolBalance: '—', poolOutstanding: '—', poolCash: '—' };
              } else if (navRead.kind === 'value') {
                poolRead = poolFigures(
                  navRead.value,
                  outRead.kind === 'value' ? outRead.value : null,
                  decimals
                );
              } else {
                poolRead = null;
              }
            } catch {
              poolRead = null;
            }
          } catch {
            // contrato no disponible
          }
        }

        if (!walletAddress || !isAddress(walletAddress)) {
          if (!live()) return;
          setUserInfo({
            ...EMPTY_USER_INFO,
            isTokenSupported,
            curveRateBps: curveRateRead ?? 0,
            identidadExigida: !isDemoAccount(),
            canDonate: false,
            canCanjearFama: false,
            canRacha: false,
            canPagarVerificacion: false,
            founderAddress: getRealDonationWallet(),
          });
          setBalances({ ...EMPTY_BALANCES, ...(poolRead ?? {}), moneyUnconfirmed });
          return;
        }

        try {
          const bnbRead = await agreedBalance(publicRpcList(), walletAddress);
          if (!live()) return;
          if (bnbRead.kind === 'value') {
            setBalances((prev) => ({
              ...prev,
              bnbBalance: Number(formatEther(bnbRead.value)).toFixed(4),
              moneyUnconfirmed,
              ...(poolRead ?? {}),
            }));
          } else if (bnbRead.kind === 'mismatch') {
            moneyUnconfirmed = true;
            setBalances((prev) => ({
              ...prev,
              bnbBalance: '—',
              moneyUnconfirmed: true,
              ...(poolRead ?? {}),
            }));
          } else if (poolRead) {
            setBalances((prev) => ({ ...prev, ...poolRead, moneyUnconfirmed }));
          }
        } catch (e) {
          logErr('Error fetching ETH balance:', e);
          if (poolRead) setBalances((prev) => ({ ...prev, ...poolRead, moneyUnconfirmed }));
        }

        try {
          const balRead = await agreedUint(tokenContract, 'balanceOf', [walletAddress]);
          if (balRead.kind === 'value') {
            setBalances((prev) => ({
              ...prev,
              tokenBalance: Number(formatUnits(balRead.value, decimals)).toFixed(4),
              moneyUnconfirmed,
              ...(poolRead ?? {}),
            }));
          } else if (balRead.kind === 'mismatch') {
            moneyUnconfirmed = true;
            setBalances((prev) => ({
              ...prev,
              tokenBalance: '—',
              moneyUnconfirmed: true,
              ...(poolRead ?? {}),
            }));
          } else if (poolRead) {
            setBalances((prev) => ({ ...prev, ...poolRead, moneyUnconfirmed }));
          }
        } catch (e) {
          logErr('Error fetching token balances:', e);
          if (poolRead) setBalances((prev) => ({ ...prev, ...poolRead, moneyUnconfirmed }));
        }

        if (!live()) return;

        if (!isContractConfigured()) {
          accountKnown = true;
          setUserInfo((prev) => {
            const keep =
              !prev.isRegistered &&
              !prev.hasActiveLoan &&
              !prev.kycDeclarado &&
              !prev.identityBound &&
              prev.userProgress.solicitudesCompletadas === 0;
            const base = keep ? prev : { ...EMPTY_USER_INFO };
            return {
              ...base,
              curveRateBps: curveRateRead ?? 0,
              canDonate: false,
              canCanjearFama: false,
              canRacha: false,
              canPagarVerificacion: false,
              founderAddress: prev.founderAddress || getRealDonationWallet(),
              ownerAddress: prev.ownerAddress,
              attesterAddress: prev.attesterAddress,
              adminRoster: prev.adminRoster,
              requiredConfirmations: prev.requiredConfirmations,
              proposalCount: prev.proposalCount,
              openProposal: prev.openProposal,
              isAdmin: prev.isAdmin,
              isOwner: prev.isOwner,
              maxLoanLevel: MAX_LOAN_LEVEL,
              canClaimHitos: false,
              isTokenSupported: isOfficialWorldToken(tokenAddress) || isTokenSupported,
              identidadExigida: !isDemoAccount(),
            };
          });
          setLoanTiers(visibleLoanTiers(MAX_LOAN_LEVEL));
          setBalances((prev) => {
            if (
              prev.poolBalance === EMPTY_BALANCES.poolBalance &&
              prev.poolOutstanding === EMPTY_BALANCES.poolOutstanding &&
              prev.poolCash === EMPTY_BALANCES.poolCash &&
              prev.lpBalance === EMPTY_BALANCES.lpBalance
            ) {
              return prev;
            }
            return {
              ...prev,
              poolBalance: EMPTY_BALANCES.poolBalance,
              poolOutstanding: EMPTY_BALANCES.poolOutstanding,
              poolCash: EMPTY_BALANCES.poolCash,
              lpBalance: EMPTY_BALANCES.lpBalance,
            };
          });
          return;
        }

        setUserInfo((prev) => ({
          ...prev,
          isTokenSupported,
          curveRateBps: curveRateRead ?? prev.curveRateBps,
        }));

        try {
          const creditContract = new Contract(getContractAddress(), CONTRACT_ABI, provider);
          if (!live()) return;
          let caps = {
            maxLevel: MAX_LOAN_LEVEL,
            canClaimHitos: false,
            canDonate: false,
            canCanjearFama: false,
            canRacha: false,
            canPagarVerificacion: false,
          };
          let capsRead = false;
          try {
            caps = await QuatriviumCreditService.detectarCapacidadProtocolo();
            capsRead = true;
          } catch (error) {
            logWarn('protocol caps unread:', error);
          }
          if (live() && capsRead) {
            setUserInfo((prev) => ({
              ...prev,
              maxLoanLevel: caps.maxLevel,
              canClaimHitos: caps.canClaimHitos,
              canDonate: caps.canDonate,
              canCanjearFama: caps.canCanjearFama,
              canRacha: caps.canRacha,
              canPagarVerificacion: caps.canPagarVerificacion,
            }));
          }

          try {
            const [loan, registeredFlag] = await Promise.all([
              creditContract.usuarios(walletAddress).catch(() => null),
              creditContract.humanosVerificados(walletAddress).catch(() => null),
            ]);
            if (!live()) return;

            const principal = loan ? BigInt(loan.montoActivo) : 0n;
            const hasLoan = principal > 0n;
            let activeLoan: ActiveLoan | null = null;
            let keepPreviousDebt = false;

            if (loan && principal > 0n) {
              let totalDue = principal;
              let debtHidden = false;
              const debtData = creditContract.interface.encodeFunctionData('obtenerDeuda', [
                walletAddress,
              ]);
              const debtAgreed = await agreedCallData(
                publicRpcList(),
                await creditContract.getAddress(),
                debtData
              );
              if (debtAgreed.kind === 'value') {
                const decoded = creditContract.interface.decodeFunctionResult(
                  'obtenerDeuda',
                  debtAgreed.value
                );
                totalDue = BigInt(decoded.total ?? decoded[2]);
              } else if (debtAgreed.kind === 'mismatch') {
                moneyUnconfirmed = true;
                debtHidden = true;
                totalDue = 0n;
                setBalances((prev) => ({ ...prev, moneyUnconfirmed: true }));
              } else {
                keepPreviousDebt = true;
              }

              const loanToken = String(loan.monedaActivo || tokenAddress).toLowerCase();
              const meta = getTokenMeta(loanToken);
              const loanDecimals = meta?.decimals ?? decimals;
              const loanSymbol = meta?.symbol ?? 'TOKEN';

              let remainingWei = totalDue.toString();
              let cuotaWei = totalDue.toString();
              let cuotasPagadas = 0;
              let cuotasTotales = 1;
              let proximaCuota = Number(loan.vencimiento);
              if (!keepPreviousDebt && !debtHidden) {
                try {
                  const planData = creditContract.interface.encodeFunctionData('planPago', [
                    walletAddress,
                  ]);
                  const planAgreed = await agreedCallData(
                    publicRpcList(),
                    await creditContract.getAddress(),
                    planData
                  );
                  if (planAgreed.kind === 'value') {
                    const plan = creditContract.interface.decodeFunctionResult(
                      'planPago',
                      planAgreed.value
                    );
                    const pagado = BigInt(plan.pagado);
                    const restantes = totalDue > pagado ? totalDue - pagado : 0n;
                    const totales = Math.max(1, Number(plan.totales) || 1);
                    const pagadas = Number(plan.pagadas);
                    const left = Math.max(1, totales - pagadas);
                    remainingWei = restantes.toString();
                    cuotaWei = (left <= 1 ? restantes : restantes / BigInt(left)).toString();
                    cuotasPagadas = pagadas;
                    cuotasTotales = totales;
                    proximaCuota = Number(plan.venceCuota) || Number(loan.vencimiento);
                  } else if (planAgreed.kind === 'mismatch') {
                    moneyUnconfirmed = true;
                    debtHidden = true;
                    setBalances((prev) => ({ ...prev, moneyUnconfirmed: true }));
                  }
                } catch {
                  // contrato anterior sin plan de cuotas
                }
              }

              if (!keepPreviousDebt) {
                activeLoan = {
                  tierId: Number(loan.nivelActual || 0),
                  principalWei: principal.toString(),
                  totalDueWei: totalDue.toString(),
                  totalDueLabel: debtHidden ? '—' : formatDue(totalDue, loanDecimals, loanSymbol),
                  remainingWei,
                  cuotaWei,
                  cuotaLabel: debtHidden
                    ? '—'
                    : formatDue(BigInt(cuotaWei), loanDecimals, loanSymbol),
                  remainingLabel: debtHidden
                    ? '—'
                    : formatDue(BigInt(remainingWei), loanDecimals, loanSymbol),
                  cuotasPagadas,
                  cuotasTotales,
                  proximaCuota,
                  token: loanToken,
                  tokenSymbol: loanSymbol,
                  vencimiento: Number(loan.vencimiento),
                };
              }
            }

            const nowSec = Math.floor(Date.now() / 1000);
            const overdue = Boolean(
              activeLoan &&
                ((activeLoan.vencimiento > 0 && nowSec > activeLoan.vencimiento) ||
                  (activeLoan.proximaCuota > 0 && nowSec > activeLoan.proximaCuota))
            );
            const loanReadOk = loan !== null;
            const registeredReadOk = registeredFlag !== null;
            if (!loanReadOk && !registeredReadOk) {
              logWarn('Loan/registration RPC failed; keeping last known status');
            } else {
              const registered = registeredReadOk ? Boolean(registeredFlag) || hasLoan : hasLoan;
              setUserInfo((prev) => ({
                ...prev,
                hasActiveLoan: loanReadOk ? hasLoan : prev.hasActiveLoan,
                moneyUnconfirmed,
                activeLoan: keepPreviousDebt
                  ? prev.activeLoan
                  : loanReadOk
                    ? activeLoan
                    : prev.activeLoan,
                isDelinquent: loanReadOk ? overdue : prev.isDelinquent,
                isRegistered: registeredReadOk ? registered : hasLoan || prev.isRegistered,
              }));
              if (registeredReadOk) setRegistrationKnown(true);
              if (loanReadOk && registeredReadOk) {
                chainStatusReadyRef.current = true;
                persistCreditStatus(walletAddress, registered, hasLoan);
              }
            }
          } catch (e) {
            logErr('Error fetching user loan status:', e);
          }

          try {
            const altaHecha = Boolean(await QuatriviumCreditService.altaPagada(walletAddress));
            accountKnown = true;
            if (live()) {
              setUserInfo((prev) => ({ ...prev, altaPagada: altaHecha }));
            }
          } catch (e) {
            logErr('Error fetching alta status:', e);
          }

          loanReadsSettled = true;
          accountKnown = true;
          if (live()) setGatesReady(true);

          try {
            const progress = await QuatriviumCreditService.obtenerProgresoUsuario(walletAddress);
            const lastTs = Number(progress.ultimoPrestamoTimestamp);
            const paidAt = await readLoanFullyPaidAt(walletAddress);
            const currentLevel =
              Number(progress.nivelActual) > 0 ? Number(progress.nivelActual) : 1;
            if (live()) {
              setUserInfo((prev) => {
                const chainTs =
                  Number.isFinite(lastTs) && lastTs > 0
                    ? Math.max(Math.floor(lastTs), prev.userProgress.ultimoPrestamoTimestamp || 0)
                    : prev.userProgress.ultimoPrestamoTimestamp || 0;
                const ancla = Math.max(chainTs, paidAt);
                return {
                  ...prev,
                  userProgress: {
                    nivelActual: currentLevel,
                    solicitudesCompletadas: Number(progress.solicitudesCompletadas),
                    ultimoPrestamoTimestamp: chainTs,
                    cooldownAncla: ancla,
                    cooldownRestante: esperaParaVolverAPedir(chainTs, paidAt),
                    bonusPending: Number(progress.bonusPending || 0),
                    nextMilestone: Number(progress.nextMilestone || 0),
                    lastHito: Number(progress.lastHito || 0),
                  },
                  ...(progress.donatedWei == null
                    ? {}
                    : {
                        donatedUsd: Number(
                          formatUnits(BigInt(asWeiString(progress.donatedWei)), 18)
                        ),
                      }),
                };
              });
            }
          } catch (e) {
            logErr('Error fetching user progress:', e);
          }

          try {
            const fama = await QuatriviumCreditService.obtenerFama(walletAddress);
            const racha = await QuatriviumCreditService.obtenerRacha(walletAddress);
            if (live() && (fama || racha)) {
              setUserInfo((prev) => ({
                ...prev,
                ...(fama
                  ? {
                      famaCaja: fama.caja,
                      famaRed: fama.red,
                      famaRacha: fama.racha,
                      famaCanjeada: fama.canjeada,
                      famaRedCanjeada: fama.redCanjeada,
                      famaDisponible: fama.disponible,
                      famaRedDisponible: fama.redDisponible,
                    }
                  : {}),
                ...(racha ? { racha } : {}),
              }));
            }
          } catch (e) {
            logErr('Error fetching fame:', e);
          }

          try {
            if (opts?.silent && onChainTiersReadyRef.current) {
              // Solo se contrastan los 100 niveles semilla. 101–1000 son fórmula local.
            } else {
              const overlay = new Map<number, LoanTier>();
              const scan = LOAN_TIERS.filter((tier) => tier.id <= ONCHAIN_TIER_SCAN);
              for (let start = 0; start < scan.length && live(); start += 20) {
                const batch = scan.slice(start, start + 20);
                const rows = await Promise.all(
                  batch.map(async (base) => {
                    try {
                      const row = await creditContract.niveles(base.id);
                      const monto = BigInt(row[0] ?? 0);
                      if (monto === 0n) return base;
                      return overlayOnChainTier(base, monto, BigInt(row[1]), BigInt(row[2]));
                    } catch {
                      return base;
                    }
                  })
                );
                rows.forEach((tier) => overlay.set(tier.id, tier));
              }
              if (live()) {
                onChainTiersReadyRef.current = true;
                setLoanTiers(
                  visibleLoanTiers(caps.maxLevel).map((tier) => {
                    const next = overlay.get(tier.id) || tier;
                    return {
                      ...next,
                      requiredCount: requiredCountForLiveLevel(next.id, caps.maxLevel),
                    };
                  })
                );
              }
            }
          } catch {
            if (live()) setLoanTiers(visibleLoanTiers(caps.maxLevel));
          }

          try {
            const supported = Boolean(await creditContract.supportedToken(tokenAddress));
            let nextCurve = 0;
            let curveRead = false;
            try {
              nextCurve = Number(await creditContract.obtenerTasaInteresActual(tokenAddress));
              curveRead = true;
            } catch {
              curveRead = false;
            }
            setUserInfo((prev) => ({
              ...prev,
              isTokenSupported: supported,
              curveRateBps: curveRead ? nextCurve : prev.curveRateBps,
            }));
          } catch (e) {
            logWarn('supportedToken failed:', e);
            setUserInfo((prev) => ({
              ...prev,
              isTokenSupported: prev.isTokenSupported || isOfficialWorldToken(tokenAddress),
            }));
          }

          try {
            const lpRead = await agreedUint(creditContract, 'valorLp', [
              walletAddress,
              tokenAddress,
            ]);
            if (lpRead.kind === 'mismatch') {
              moneyUnconfirmed = true;
              setBalances((prev) => ({ ...prev, lpBalance: '—', moneyUnconfirmed: true }));
            } else if (lpRead.kind === 'value') {
              setBalances((prev) => ({
                ...prev,
                lpBalance: Number(formatUnits(lpRead.value, decimals)).toFixed(4),
                moneyUnconfirmed,
              }));
            }
          } catch (e) {
            logWarn('valorLp failed:', e);
          }

          try {
            const navRead = await agreedUint(creditContract, 'totalLiquidity', [tokenAddress]);
            const outRead = await agreedUint(creditContract, 'outstandingLoans', [tokenAddress]);
            if (navRead.kind === 'mismatch' || outRead.kind === 'mismatch') {
              moneyUnconfirmed = true;
              setBalances((prev) => ({
                ...prev,
                poolBalance: '—',
                poolOutstanding: '—',
                poolCash: '—',
                moneyUnconfirmed: true,
              }));
            } else if (navRead.kind === 'value') {
              const figures = poolFigures(
                navRead.value,
                outRead.kind === 'value' ? outRead.value : null,
                decimals
              );
              setBalances((prev) => ({ ...prev, ...figures, moneyUnconfirmed }));
            }
          } catch {
            // La lectura no llegó: se conserva la cifra anterior, no se pinta 0.
          }

          try {
            const history = await creditContract.obtenerHistorialUsuario(walletAddress);
            setUserInfo((prev) => {
              const loan = prev.activeLoan;
              const nowSec = Math.floor(Date.now() / 1000);
              const overdue = Boolean(
                loan &&
                  ((loan.vencimiento > 0 && nowSec > loan.vencimiento) ||
                    (loan.proximaCuota > 0 && nowSec > loan.proximaCuota))
              );
              return {
                ...prev,
                reputation: Number(history.puntosReputacion ?? history[0]),
                isDelinquent: Boolean(history.moroso ?? history[1]) || overdue,
                creditHistory: {
                  paidOnTime: Number(history.pagadosATiempo ?? history[2]),
                  missedLoans: Number(history.morosos ?? history[3]),
                  penalties: Number(history.totalPenalizaciones ?? history[4]),
                },
              };
            });
          } catch (e) {
            logErr('Error fetching credit history:', e);
          }

          try {
            const red = await creditContract.obtenerRedReputacion(walletAddress);
            setUserInfo((prev) => ({
              ...prev,
              networkPoints: Number(red.puntos ?? red[0] ?? 0),
              networkBonusesPaid: Number(red.bonosCobrados ?? red[1] ?? 0),
              networkBonusThreshold:
                Number(red.umbral ?? red[2] ?? REFERRAL_BONUS_THRESHOLD) ||
                REFERRAL_BONUS_THRESHOLD,
              referralPoints:
                Number(red.puntosPorReferido ?? red[4] ?? REFERRAL_REPUTATION_POINTS) ||
                REFERRAL_REPUTATION_POINTS,
            }));
          } catch {
            // Contrato desplegado antes de los bonos de red.
          }

          try {
            const ownerAddress = await QuatriviumCreditService.obtenerOwner();
            let isAdmin = false;
            try {
              isAdmin = Boolean(await creditContract.admins(walletAddress));
            } catch {
              isAdmin = walletAddress.toLowerCase() === String(ownerAddress).toLowerCase();
            }
            setUserInfo((prev) => ({
              ...prev,
              isOwner: walletAddress.toLowerCase() === String(ownerAddress).toLowerCase(),
              isAdmin:
                isAdmin || walletAddress.toLowerCase() === String(ownerAddress).toLowerCase(),
              paused: false,
              ownerAddress: String(ownerAddress || ''),
            }));
            const roster: string[] = [];
            for (let i = 0; i < 3; i += 1) {
              try {
                const item = String(await creditContract.ownerList(i));
                if (item && !/^0x0+$/i.test(item)) roster.push(item);
              } catch {
                break;
              }
            }
            let confirms = 1;
            let proposals = 0;
            try {
              confirms = Number(await creditContract.requiredConfirmations()) || 1;
            } catch {
              confirms = 1;
            }
            try {
              proposals = Number(await creditContract.proposalCount()) || 0;
            } catch {
              proposals = 0;
            }
            let openProposal: OpenAdminProposal | null = null;
            for (let id = proposals; id >= 1 && id >= proposals - 12; id -= 1) {
              try {
                const row = await creditContract.proposals(id);
                const executed = Boolean(row.executed ?? row[4]);
                const cancelled = Boolean(row.cancelled ?? row[5]);
                const eta = Number(row.eta ?? row[1]);
                if (executed || cancelled || eta <= 0) continue;
                const decoded = decodeAdminCalldata(String(row.data ?? row[2] ?? '0x'));
                openProposal = {
                  id,
                  selector: decoded.name || decoded.target,
                  actionKey: decoded.actionKey,
                  target: decoded.target,
                  eta,
                  confirms: Number((row.confirms ?? row[3]) || 0),
                  executed,
                  cancelled,
                  proposer: String(row.proposer ?? row[0] ?? ''),
                };
                break;
              } catch {
                continue;
              }
            }
            setUserInfo((prev) => ({
              ...prev,
              adminRoster: roster,
              requiredConfirmations: confirms,
              proposalCount: proposals,
              openProposal,
            }));
          } catch (e) {
            logErr('Error fetching owner status:', e);
          }

          try {
            let fundador: string | null = null;
            try {
              fundador = String(await creditContract.fundador());
            } catch {
              fundador = null;
            }
            const attester: string | null = null;
            let padre: string | null = null;
            let bonoActivacionCobrado: boolean | null = null;
            try {
              const nodo = await creditContract.redGenealogica(walletAddress);
              padre = String(nodo.padre ?? nodo[0] ?? '');
              bonoActivacionCobrado = Boolean(nodo.bonoActivacionCobrado ?? nodo[1]);
            } catch {
              padre = null;
              bonoActivacionCobrado = null;
            }
            let royaltiesCongeladas: boolean | null = null;
            try {
              royaltiesCongeladas = Boolean(
                await creditContract.dispersionCongelada(walletAddress)
              );
            } catch {
              royaltiesCongeladas = null;
            }
            setUserInfo((prev) => {
              const founderNow = fundador === null ? prev.referral.fundador : fundador;
              return {
                ...prev,
                founderAddress:
                  fundador === null
                    ? prev.founderAddress || getRealDonationWallet()
                    : fundador || getRealDonationWallet(),
                attesterAddress: attester === null ? prev.attesterAddress : attester,
                isRegistered:
                  prev.isRegistered ||
                  (Boolean(founderNow) && walletAddress.toLowerCase() === founderNow.toLowerCase()),
                referral: {
                  padre: padre === null ? prev.referral.padre : padre,
                  fundador: founderNow,
                  isFundador:
                    Boolean(founderNow) && walletAddress.toLowerCase() === founderNow.toLowerCase(),
                  bonoActivacionCobrado:
                    bonoActivacionCobrado === null
                      ? prev.referral.bonoActivacionCobrado
                      : bonoActivacionCobrado,
                  royaltiesCongeladas:
                    royaltiesCongeladas === null
                      ? prev.referral.royaltiesCongeladas
                      : royaltiesCongeladas,
                },
              };
            });
          } catch (e) {
            logErr('Error fetching referral network:', e);
          }
        } catch (e) {
          logErr('Error fetching protocol info:', e);
        }
      } catch (fetchError) {
        accountKnown = true;
        if (!live()) return;
        const errorMessage =
          fetchError instanceof Error ? fetchError.message : 'Failed to fetch balances';
        setError(errorMessage);
        if (!isContractConfigured()) {
          setUserInfo((prev) => {
            if (
              !prev.isRegistered &&
              !prev.hasActiveLoan &&
              !prev.kycDeclarado &&
              !prev.identityBound &&
              prev.userProgress.solicitudesCompletadas === 0
            ) {
              return prev;
            }
            return { ...EMPTY_USER_INFO };
          });
          setLoanTiers(visibleLoanTiers(MAX_LOAN_LEVEL));
        }
      } finally {
        if (live()) {
          setIsLoading(false);
          if (accountKnown) setGatesReady(true);
          if (loanReadsSettled) setLoanReadsReady(true);
        }
      }
    },
    [walletAddress, tokenAddress, tokenDecimals]
  );

  const markKycDeclared = useCallback(() => {
    publishKycDeclared();
  }, []);

  useEffect(
    () =>
      subscribeKycDeclared(() => {
        setUserInfo((prev) => ({ ...prev, kycDeclarado: true }));
      }),
    []
  );

  useEffect(() => {
    setGatesReady(false);
    setRegistrationKnown(false);
    chainStatusReadyRef.current = false;
    onChainTiersReadyRef.current = false;
    if (!walletAddress || !isAddress(walletAddress)) return;
    const wallet = walletAddress.toLowerCase();
    const hydrate = () => {
      if (!isContractConfigured()) return;
      AsyncStorage.getItem(creditStatusKey(walletAddress))
        .then((raw) => {
          if (!raw) return;
          const saved = JSON.parse(raw) as {
            isRegistered?: boolean;
            hasActiveLoan?: boolean;
            contract?: string;
          };
          if (walletAddress.toLowerCase() !== wallet) return;
          if (
            !canHydrateCreditStatus({
              configured: isContractConfigured(),
              chainReady: chainStatusReadyRef.current,
              savedContract: saved.contract,
              currentContract: getContractAddress(),
            })
          ) {
            return;
          }
          setUserInfo((prev) => ({
            ...prev,
            isRegistered: Boolean(saved.isRegistered),
            hasActiveLoan: Boolean(saved.hasActiveLoan),
          }));
        })
        .catch(() => {});
    };
    hydrate();
    return subscribeRuntimeMode(() => {
      chainStatusReadyRef.current = false;
      onChainTiersReadyRef.current = false;
      hydrate();
    });
  }, [walletAddress]);

  useEffect(() => {
    fetchBalances();
  }, [fetchBalances]);

  useEffect(
    () =>
      subscribeRuntimeMode(() => {
        chainStatusReadyRef.current = false;
        onChainTiersReadyRef.current = false;
        setGatesReady(false);
        setRegistrationKnown(false);
        setLoanReadsReady(false);
        void fetchBalances();
      }),
    [fetchBalances]
  );

  // Auto-refresh cada 30 s cuando hay wallet conectada para mantener el saldo al día
  useEffect(() => {
    if (!walletAddress) return;
    const id = setInterval(() => {
      void fetchBalances({ silent: true });
    }, 30_000);
    return () => clearInterval(id);
  }, [walletAddress, fetchBalances]);

  return {
    balances,
    userInfo,
    loanTiers,
    isLoading,
    gatesReady,
    registrationKnown,
    loanReadsReady,
    markKycDeclared,
    error,
    refetch: fetchBalances,
  };
};
