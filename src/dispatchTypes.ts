export type UserRole = 'admin' | 'staff';

export type InviteQualificationType = 'invitable' | 'advanced_invitable';

export type DispatchStatusCode =
  | 'pending_assign'
  | 'assigned'
  | 'inviting'
  | 'invite_success'
  | 'invite_failed'
  | 'recycled';

export type DispatchActionType = 'manual_assign' | 'round_robin_assign' | 'recycle';

export type StaffOperationType =
  | 'login'
  | 'update_status'
  | 'contact_tiktok'
  | 'copy_script';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  avatarUrl?: string;
  role: UserRole;
  isActive: boolean;
}

export interface EmployeeAccount {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  roundRobinCursor: number;
  createdAtMs: number;
  updatedAtMs: number;
  assignedCount: number;
  invitingCount: number;
  successCount: number;
  failedCount: number;
  successRate: number;
}

export interface PoolStreamerItem {
  id: number;
  streamerUid: string;
  nickname: string;
  region: string;
  country: string;
  followers: number;
  coins: number;
  todayDiamonds?: number;
  todayEarnings?: number;
  todayRevenue?: number;
  sessions30d: number | null;
  hours30d: number | null;
  inviteQualification: InviteQualificationType;
  verifyNote: string;
  dispatchStatus: DispatchStatusCode;
  assignedEmployeeId: number | null;
  assignedEmployeeName: string;
  assignedEmployeeUsername: string;
  assignedById: number | null;
  assignedByName: string;
  assignedAtMs: number | null;
  assignedAtText: string;
  contactedAtMs: number | null;
  contactedAtText: string;
  isContacted: boolean;
  recycleCount: number;
  staffRemark: string;
  enteredPoolAtMs: number;
  enteredPoolAtText: string;
  updatedAtMs: number;
  updatedAtText: string;
}

export interface DispatchLogRecord {
  id: number;
  streamerUid: string;
  actionType: DispatchActionType;
  operatorId: number;
  operatorName: string;
  targetEmployeeId: number | null;
  targetEmployeeName: string;
  batchId: string;
  createdAtMs: number;
  createdTimeText: string;
}

export interface StaffOperationLogRecord {
  id: number;
  employeeId: number;
  employeeUsername: string;
  employeeName: string;
  streamerUid: string;
  operationType: StaffOperationType;
  oldStatus: string;
  newStatus: string;
  detail: string;
  createdAtMs: number;
  createdTimeText: string;
}

export interface EmployeePerformanceRow {
  employeeId: number;
  username: string;
  displayName: string;
  isActive: boolean;
  currentAssignedCount: number;
  cumulativeDispatchedCount: number;
  invitingCount: number;
  inviteSuccessCount: number;
  inviteFailedCount: number;
  successRate: number;
}

export interface DispatchOverviewSummary {
  publicPoolAvailableCount: number;
  standardInvitablePoolCount?: number;
  advancedInvitablePoolCount?: number;
  pendingAssignCount: number;
  recycledPoolCount: number;
  assignedActiveCount: number;
  invitingCount: number;
  inviteSuccessCount: number;
  inviteFailedCount: number;
  totalPoolStreamers: number;
  activeEmployeesCount: number;
  totalEmployeesCount: number;
  inviteScriptTemplate: string;
}

export interface StaffPersonalSummary {
  assignedTotal: number;
  pendingFollowCount: number;
  invitingCount: number;
  inviteSuccessCount: number;
  inviteFailedCount: number;
  successRate: number;
  inviteScriptTemplate: string;
}

export interface PoolFilterFacets {
  regions: string[];
  countries: string[];
}
