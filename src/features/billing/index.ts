export { BillingPanel } from './ui/BillingPanel';
export { BillDetailDialog } from './ui/BillDetailDialog';
export { MiniReplay } from './ui/MiniReplay';
export { buildCanonicalBill, getCanonicalBill, buildArchiveBill, assembleBill } from './lib/bill';
export { shapleyValues, marginalTraces, largestRemainderCents, coalitionKey, nameSwapInvariantHolds } from './lib/allocation';
export {
  searchDirect, searchRefuel, bestCoalitionRoute, evaluatePlan,
  makeLegBurns, measureVoyageFuel, buildDeviatedActual, parcelsLoadMass, contextMass,
} from './lib/routes';
export { BILL_ID, BILL_PARCELS, BILL_COMMITMENT, BILL_CONTEXT, BILL_DEVIATION } from './model/scenario';
export type {
  ShipperParcel, BillCommitment, BillContext, RouteEvaluation, RouteMode, LegParams, ComputedLeg,
  FuelBill, BillItem, RouteFacts, SignatureInfo, MarginalTrace,
} from './model/types';
