/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import {
  AccountStatus,
  ActivityRecord,
  AppUser,
  AuditLogEntry,
  CompanyRecord,
  CorrectionRequest,
  CustomFieldValue,
  EmployeeScheduleConfig,
  EmployeeShiftState,
  FormTemplate,
  GlobalAdminConfig,
  LeaveRecord,
  LeaveStatus,
  ManagedEmployee,
  NavModuleId,
  OutingAuthorizationRequest,
  OutingReason,
  PauseSlot,
  Permission,
  ProductionObjective,
  ProjectFormField,
  ProjectRecord,
  QualityControlRecord,
  QualityCriterionConfig,
  QualityCriterionResult,
  QualityStatus,
  ReceptionChannel,
  ReferenceTimeEntry,
  ServiceStatus,
  TaskRecord,
  TeamRecord,
  ThemeMode,
} from './core/types';
import { canAccessModule, getDefaultModuleForRole, hasPermission } from './core/permissions';
import {
  CreateUserInput,
  ExcelImportExecutionResult,
  ExcelImportRowInput,
  clockService,
  storageService,
} from './services/storageService';
import { authService } from './services/authService';
import { employeeWorkflowService } from './services/employeeWorkflowService';
import { auditService } from './services/auditService';
import { leaveService } from './services/leaveService';
import { qualityControlService } from './services/qualityControlService';
import { outingService } from './services/outingService';
import { projectManagementService } from './services/projectManagementService';
import { correctionRequestService } from './services/correctionRequestService';
import { scheduleService } from './services/scheduleService';
import { InitialAdminSetupScreen } from './components/auth/InitialAdminSetupScreen';
import { LoginScreen } from './components/auth/LoginScreen';
import { AppShell } from './components/layout/AppShell';
import { EmployeeDashboard } from './components/employee/EmployeeDashboard';
import { EmployeeTreatmentView } from './components/employee/EmployeeTreatmentView';
import { EmployeeActivitiesView } from './components/employee/EmployeeActivitiesView';
import { EmployeeHistoryView } from './components/employee/EmployeeHistoryView';
import { EmployeeStatsView } from './components/employee/EmployeeStatsView';
import { ProfileView } from './components/profile/ProfileView';
import { ManagementDashboard } from './components/management/ManagementDashboard';
import { EmployeesTeamsView } from './components/management/EmployeesTeamsView';
import { ProjectsManagementView } from './components/management/ProjectsManagementView';
import { SchedulesOutingsView } from './components/management/SchedulesOutingsView';
import { QualityControlView } from './components/management/QualityControlView';
import { ObjectivesStatsView } from './components/management/ObjectivesStatsView';
import { ReportsView } from './components/management/ReportsView';
import { SettingsAuditView } from './components/management/SettingsAuditView';
import { LeavesManagementView } from './components/management/LeavesManagementView';
import { PlanningView } from './components/management/PlanningView';

export default function App() {
  const [currentUser, setCurrentUser] = useState<AppUser | null>(() =>
    authService.getSessionUser()
  );
  const [supervisorPermissions, setSupervisorPermissions] = useState<Permission[]>(() =>
    storageService.getSupervisorPermissions()
  );
  const [activeModule, setActiveModule] = useState<NavModuleId>(() => {
    const u = authService.getSessionUser();
    return u ? getDefaultModuleForRole(u.role) : 'employee_home';
  });
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const u = authService.getSessionUser();
    return u ? storageService.getUserTheme(u.id) : storageService.getFallbackTheme();
  });

  const [adminConfig, setAdminConfig] = useState<GlobalAdminConfig>(() =>
    storageService.getAdminConfig()
  );
  const [schedules, setSchedules] = useState<EmployeeScheduleConfig[]>(() =>
    scheduleService.getSchedules()
  );
  const [outingRequests, setOutingRequests] = useState<OutingAuthorizationRequest[]>(() =>
    outingService.getRequests()
  );
  const [companies, setCompanies] = useState<CompanyRecord[]>(() =>
    storageService.getCompanies()
  );
  const [tasks, setTasks] = useState<TaskRecord[]>(() => storageService.getTasks());
  const [allProjects, setAllProjects] = useState<ProjectRecord[]>(() =>
    projectManagementService.getProjects()
  );
  const [formTemplates, setFormTemplates] = useState<FormTemplate[]>(() =>
    projectManagementService.getFormTemplates()
  );
  const [treatmentActivities, setTreatmentActivities] = useState(() =>
    storageService.getAllTreatmentActivities()
  );
  const [employees, setEmployees] = useState<ManagedEmployee[]>(() =>
    storageService.getEmployees()
  );
  const [teams, setTeams] = useState<TeamRecord[]>(() => storageService.getTeams());
  const [referenceTimes, setReferenceTimes] = useState<ReferenceTimeEntry[]>(() =>
    storageService.getReferenceTimes()
  );
  const [objectives, setObjectives] = useState<ProductionObjective[]>(() =>
    storageService.getObjectives()
  );
  const [qualityCriteria, setQualityCriteria] = useState<QualityCriterionConfig[]>(() =>
    storageService.getQualityCriteria()
  );
  const [qualityControls, setQualityControls] = useState<QualityControlRecord[]>(() => {
    const u = authService.getSessionUser();
    return u ? qualityControlService.getForUser(u).records : [];
  });
  const [correctionRequests, setCorrectionRequests] = useState<CorrectionRequest[]>(() =>
    correctionRequestService.getRequests()
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(() =>
    auditService.getLogs()
  );
  const [planningAuthorizedUserIds, setPlanningAuthorizedUserIds] = useState<string[]>(() =>
    storageService.getPlanningAuthorizedUserIds()
  );
  const [leaves, setLeaves] = useState<LeaveRecord[]>(() => {
    const u = authService.getSessionUser();
    return u && leaveService.canUserManageLeaves(u)
      ? leaveService.getLeavesForManagement(u).leaves
      : [];
  });
  const [planningRevision, setPlanningRevision] = useState<number>(0);

  const [shiftState, setShiftState] = useState<EmployeeShiftState | null>(() => {
    const u = authService.getSessionUser();
    return u && u.role === 'employee' ? storageService.getShiftState(u.id) : null;
  });

  const [activities, setActivities] = useState<ActivityRecord[]>(() => {
    const u = authService.getSessionUser();
    return u && u.role === 'employee' ? storageService.getActivitiesForUser(u.id) : [];
  });

  const [lastSavedActivity, setLastSavedActivity] = useState<ActivityRecord | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => clockService.nowMs());

  useEffect(() => {
    storageService.applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    if (!currentUser || currentUser.role !== 'employee') return;
    const id = window.setInterval(() => {
      setNowMs(clockService.nowMs());
    }, 1000);
    return () => window.clearInterval(id);
  }, [currentUser]);

  const refreshAllStores = (targetUser: AppUser | null = currentUser) => {
    setSupervisorPermissions(storageService.getSupervisorPermissions());
    setAdminConfig(storageService.getAdminConfig());
    setSchedules(scheduleService.getSchedules());
    setOutingRequests(outingService.getRequests());
    setCompanies(storageService.getCompanies());
    setTasks(storageService.getTasks());
    setAllProjects(projectManagementService.getProjects());
    setFormTemplates(projectManagementService.getFormTemplates());
    setTreatmentActivities(storageService.getAllTreatmentActivities());
    setEmployees(storageService.getEmployees());
    setTeams(storageService.getTeams());
    setReferenceTimes(storageService.getReferenceTimes());
    setObjectives(storageService.getObjectives());
    setQualityCriteria(storageService.getQualityCriteria());
    setQualityControls(
      targetUser ? qualityControlService.getForUser(targetUser).records : []
    );
    setCorrectionRequests(correctionRequestService.getRequests());
    setAuditLogs(auditService.getLogs());
    setPlanningAuthorizedUserIds(storageService.getPlanningAuthorizedUserIds());
    if (targetUser && leaveService.canUserManageLeaves(targetUser)) {
      setLeaves(leaveService.getLeavesForManagement(targetUser).leaves);
    } else {
      setLeaves([]);
    }
  };

  const loadUserWorkspace = (user: AppUser) => {
    authService.setSessionUser(user.id);
    const hydrated = authService.getSessionUser() ?? user;
    const userTheme = storageService.getUserTheme(hydrated.id);
    storageService.applyThemeToDocument(userTheme);
    setTheme(userTheme);
    setCurrentUser(hydrated);
    setActiveModule(getDefaultModuleForRole(hydrated.role));
    setLastSavedActivity(null);
    refreshAllStores(hydrated);
    if (hydrated.role === 'employee') {
      setShiftState(storageService.getShiftState(hydrated.id));
      setActivities(storageService.getActivitiesForUser(hydrated.id));
    } else {
      setShiftState(null);
      setActivities([]);
    }
    setNowMs(clockService.nowMs());
  };

  const handleChangeTheme = (nextTheme: ThemeMode) => {
    if (currentUser) {
      storageService.setUserTheme(currentUser.id, nextTheme);
    } else {
      storageService.applyThemeToDocument(nextTheme);
    }
    setTheme(nextTheme);
  };

  const handleLogout = () => {
    authService.setSessionUser(null);
    setCurrentUser(null);
    setShiftState(null);
    setActivities([]);
    setLeaves([]);
    setLastSavedActivity(null);
  };

  const handleSelectModule = (moduleId: NavModuleId) => {
    if (!currentUser) return;
    const canPlan = storageService.canUserAccessPlanning(currentUser);
    if (canAccessModule(currentUser.role, moduleId, supervisorPermissions, canPlan)) {
      setActiveModule(moduleId);
    }
  };

  // --- Actions Employé (Chronomètres, Pauses, Sorties, Corrections) ---
  const handleChangeServiceStatus = (status: ServiceStatus) => {
    if (!currentUser || currentUser.role !== 'employee') return;
    const updated = employeeWorkflowService.transitionServiceStatus(currentUser.id, status);
    setShiftState(updated);
    setNowMs(clockService.nowMs());
  };

  const handleStartTreatment = (projectId?: string): string | null => {
    if (!currentUser || currentUser.role !== 'employee') return null;
    const res = employeeWorkflowService.startTreatmentSession(currentUser.id, projectId);
    setShiftState(res.shiftState);
    if (!res.error) setLastSavedActivity(null);
    setNowMs(clockService.nowMs());
    return res.error ?? null;
  };

  const handleStartPause = (slot: PauseSlot): string | null => {
    if (!currentUser || currentUser.role !== 'employee') return null;
    const res = employeeWorkflowService.startPauseSession(currentUser.id, slot);
    setShiftState(res.shiftState);
    if (!res.error) setLastSavedActivity(null);
    setNowMs(clockService.nowMs());
    return res.error ?? null;
  };

  const handleStartOuting = (
    reason: OutingReason,
    authReq?: OutingAuthorizationRequest | null
  ): string | null => {
    if (!currentUser || currentUser.role !== 'employee') return null;
    const res = employeeWorkflowService.startOutingSession(currentUser.id, reason, authReq);
    setShiftState(res.shiftState);
    if (!res.error) setLastSavedActivity(null);
    setNowMs(clockService.nowMs());
    return res.error ?? null;
  };

  const handleUpdateTimerFields = (patch: {
    taskId?: string;
    taskTitle?: string;
    companyId?: string;
    clientName?: string;
    dossierRef?: string;
    notes?: string;
    receptionChannel?: ReceptionChannel;
    receptionDateTime?: string;
    recipientEmail?: string;
    teamsRequesterName?: string;
    customReason?: string;
    customResponses?: Record<string, CustomFieldValue>;
  }) => {
    if (!currentUser || currentUser.role !== 'employee') return;
    const updated = employeeWorkflowService.updateActiveTimerFields(currentUser.id, patch);
    setShiftState(updated);
  };

  const handleCompleteTimer = (): string[] | null => {
    if (!currentUser || currentUser.role !== 'employee') return null;
    const { shiftState: updatedShift, savedRecord, validationErrors } =
      employeeWorkflowService.completeTimerSession(currentUser.id, {
        fullName: currentUser.fullName,
        teamId: currentUser.teamId,
      });
    setShiftState(updatedShift);
    if (validationErrors && validationErrors.length > 0) {
      return validationErrors;
    }
    setActivities(storageService.getActivitiesForUser(currentUser.id));
    setQualityControls(qualityControlService.getForUser(currentUser).records);
    setTreatmentActivities(storageService.getAllTreatmentActivities());
    setEmployees(storageService.getEmployees());
    setLastSavedActivity(savedRecord);
    setNowMs(clockService.nowMs());
    return null;
  };

  const handleCreateOutingRequest = (payload: {
    reason: Extract<OutingReason, 'sortie_medecin' | 'sortie_personnelle'>;
    details: string;
    plannedWindow: string;
  }) => {
    if (!currentUser) return;
    employeeWorkflowService.createOutingRequest({ user: currentUser, ...payload });
    setOutingRequests(outingService.getRequests());
  };

  const handleCreateCorrectionRequest = (activity: ActivityRecord, reason: string) => {
    if (!currentUser) return;
    const next = employeeWorkflowService.createCorrectionRequest({
      activity,
      user: currentUser,
      reason,
    });
    setCorrectionRequests(next);
  };

  const handleSyncPending = () => {
    if (!currentUser) return;
    const synced = employeeWorkflowService.syncPendingActivitiesForUser(currentUser.id);
    setActivities(synced);
  };

  // --- Actions Gestion / Administration ---
  const handleReviewOutingRequest = (requestId: string, decision: 'approuvee' | 'refusee') => {
    if (!currentUser) return;
    setOutingRequests(outingService.review(requestId, decision, currentUser));
    setAuditLogs(auditService.getLogs());
  };

  const handleSaveEmployeeSchedule = (schedule: EmployeeScheduleConfig) => {
    if (!currentUser) return;
    setSchedules(scheduleService.saveSchedule(schedule, currentUser));
    setEmployees(storageService.getEmployees());
    setAuditLogs(auditService.getLogs());
  };

  const handleSaveAdminConfig = (config: GlobalAdminConfig) => {
    if (!currentUser) return;
    setAdminConfig(storageService.saveAdminConfig(config, currentUser));
    setAuditLogs(auditService.getLogs());
  };

  const handleSaveSupervisorPermissions = (perms: Permission[]) => {
    if (!currentUser) return;
    setSupervisorPermissions(storageService.saveSupervisorPermissions(perms, currentUser));
    setAuditLogs(auditService.getLogs());
    if (leaveService.canUserManageLeaves(currentUser)) {
      setLeaves(leaveService.getLeavesForManagement(currentUser).leaves);
    }
  };

  const handleCreateAccount = async (
    input: CreateUserInput
  ): Promise<{
    error?: string;
    createdMatricule?: string;
    provisionalPassword?: string;
  }> => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = await storageService.createManagedUser(input, currentUser);
    setEmployees(res.users);
    setSchedules(scheduleService.getSchedules());
    if (!res.error) {
      setAllProjects(projectManagementService.getProjects());
    }
    setAuditLogs(auditService.getLogs());
    return res.error
      ? { error: res.error }
      : {
          createdMatricule: res.created?.matricule,
          provisionalPassword: res.provisionalPassword,
        };
  };

  const handleImportEmployeesExcel = async (
    rows: ExcelImportRowInput[]
  ): Promise<ExcelImportExecutionResult> => {
    if (!currentUser) {
      return {
        users: employees,
        createdAccounts: [],
        rejectedItems: [],
        error: 'Session expirée.',
      };
    }
    const res = await storageService.importEmployeesFromExcel(rows, currentUser);
    setEmployees(res.users);
    setSchedules(scheduleService.getSchedules());
    setAllProjects(projectManagementService.getProjects());
    setAuditLogs(auditService.getLogs());
    return res;
  };

  const handleUpdateAccount = async (
    userId: string,
    patch: Partial<
      Pick<
        ManagedEmployee,
        | 'username'
        | 'matricule'
        | 'fullName'
        | 'email'
        | 'role'
        | 'jobTitle'
        | 'site'
        | 'teamId'
        | 'supervisorId'
        | 'plannedStart'
        | 'plannedEnd'
        | 'restDays'
        | 'dailyTargetDossiers'
        | 'accountStatus'
      >
    >,
    options?: { newPassword?: string; reason?: string; assignedProjectIds?: string[] }
  ): Promise<{ error?: string }> => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = await storageService.updateManagedUser(userId, patch, currentUser, options);
    setEmployees(res.users);
    setSchedules(scheduleService.getSchedules());
    if (!res.error) {
      setAllProjects(projectManagementService.getProjects());
    }
    setAuditLogs(auditService.getLogs());
    if (!res.error && userId === currentUser.id) {
      const refreshedSession = authService.getSessionUser();
      if (refreshedSession) {
        setCurrentUser(refreshedSession);
      }
    }
    if (!res.error) {
      setPlanningRevision((r) => r + 1);
      if (leaveService.canUserManageLeaves(currentUser)) {
        setLeaves(leaveService.getLeavesForManagement(currentUser).leaves);
      }
    }
    return res.error ? { error: res.error } : {};
  };

  const handleSetAccountStatus = (
    employeeId: string,
    status: AccountStatus,
    reason?: string
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = storageService.setEmployeeAccountStatus(employeeId, status, currentUser, reason);
    setEmployees(res.users);
    setAuditLogs(auditService.getLogs());
    if (!res.error) {
      setPlanningRevision((r) => r + 1);
      if (leaveService.canUserManageLeaves(currentUser)) {
        setLeaves(leaveService.getLeavesForManagement(currentUser).leaves);
      }
    }
    return res.error ? { error: res.error } : {};
  };

  const handleSaveTeam = (team: Omit<TeamRecord, 'id'> & { id?: string }) => {
    if (!currentUser) return;
    setTeams(storageService.saveTeam(team, currentUser));
    setAuditLogs(auditService.getLogs());
    if (leaveService.canUserManageLeaves(currentUser)) {
      setLeaves(leaveService.getLeavesForManagement(currentUser).leaves);
    }
  };

  const handleReviewCorrectionRequest = (
    requestId: string,
    decision: 'approuvee' | 'refusee',
    note?: string
  ) => {
    if (!currentUser) return;
    setCorrectionRequests(
      correctionRequestService.review(requestId, decision, currentUser, note)
    );
    setAuditLogs(auditService.getLogs());
  };

  const handleEvaluateQc = (
    qcId: string,
    payload: {
      status: QualityStatus;
      criteriaResults: QualityCriterionResult[];
      observations: string;
    }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = qualityControlService.evaluate(qcId, payload, currentUser);
    setQualityControls(res.records);
    setTreatmentActivities(storageService.getAllTreatmentActivities());
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleAddCriterion = (label: string) => {
    if (!currentUser) return;
    setQualityCriteria(storageService.addQualityCriterion(label, currentUser));
    setAuditLogs(auditService.getLogs());
  };

  const handleToggleCriterion = (id: string, active: boolean) => {
    setQualityCriteria(storageService.toggleQualityCriterion(id, active, currentUser ?? undefined));
  };

  const handleSaveReferenceTime = (companyId: string, taskId: string, minutes: number) => {
    if (!currentUser) return;
    setReferenceTimes(storageService.saveReferenceTime(companyId, taskId, minutes, currentUser));
    setAuditLogs(auditService.getLogs());
  };

  const handleAddObjective = (obj: Omit<ProductionObjective, 'id'>) => {
    if (!currentUser) return;
    setObjectives(storageService.addObjective(obj, currentUser));
    setAuditLogs(auditService.getLogs());
  };

  const handleDeleteObjective = (id: string) => {
    setObjectives(storageService.deleteObjective(id));
  };

  const handleCreateLeave = (input: {
    employeeId: string;
    startDate: string;
    endDate: string;
    startTime: string;
    endTime: string;
    motif?: string;
    status: LeaveStatus;
  }): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = leaveService.createLeave(input, currentUser);
    setLeaves(res.leaves);
    setAuditLogs(auditService.getLogs());
    if (!res.error) setPlanningRevision((r) => r + 1);
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateLeave = (
    leaveId: string,
    patch: {
      startDate: string;
      endDate: string;
      startTime: string;
      endTime: string;
      motif?: string;
      status: LeaveStatus;
    }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = leaveService.updateLeave(leaveId, patch, currentUser);
    setLeaves(res.leaves);
    setAuditLogs(auditService.getLogs());
    if (!res.error) setPlanningRevision((r) => r + 1);
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateLeaveStatus = (leaveId: string, status: LeaveStatus): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = leaveService.updateLeaveStatus(leaveId, status, currentUser);
    setLeaves(res.leaves);
    setAuditLogs(auditService.getLogs());
    if (!res.error) setPlanningRevision((r) => r + 1);
    return res.error ? { error: res.error } : {};
  };

  const handleCreateProject = (input: {
    name: string;
    code?: string;
    description?: string;
    templateId?: string;
    fields?: ProjectFormField[];
    assignedTeamIds?: string[];
    addedEmployeeIds?: string[];
    companies?: string[];
    tasks?: string[];
  }): { created?: ProjectRecord; error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.createProject(input, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return { created: res.created, error: res.error };
  };

  const handleAddProjectCompany = (projectId: string, name: string): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.addProjectCompany(projectId, name, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateProjectCompany = (
    projectId: string,
    companyId: string,
    name: string
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.updateProjectCompany(projectId, companyId, name, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleRemoveProjectCompany = (
    projectId: string,
    companyId: string
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.removeProjectCompany(projectId, companyId, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleAddProjectTask = (projectId: string, name: string): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.addProjectTask(projectId, name, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateProjectTask = (
    projectId: string,
    taskId: string,
    name: string
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.updateProjectTask(projectId, taskId, name, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleRemoveProjectTask = (projectId: string, taskId: string): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.removeProjectTask(projectId, taskId, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateProjectInfo = (
    projectId: string,
    patch: { name: string; code: string; description: string }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.updateProjectInfo(projectId, patch, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleToggleProjectActive = (projectId: string, active: boolean): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.toggleProjectActive(projectId, active, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateProjectAssignments = (
    projectId: string,
    payload: {
      assignedTeamIds: string[];
      addedEmployeeIds: string[];
      excludedEmployeeIds: string[];
    }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.updateProjectAssignments(projectId, payload, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleToggleEmployeeProjectAssignment = (
    projectId: string,
    employeeId: string,
    assigned: boolean
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.toggleEmployeeAssignmentOnProject(
      projectId,
      employeeId,
      assigned,
      currentUser
    );
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handlePublishProjectFormVersion = (
    projectId: string,
    fields: ProjectFormField[],
    options: { sourceTemplateId?: string; sourceTemplateName?: string; changeNote?: string }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.publishProjectFormVersion(projectId, fields, options, currentUser);
    setAllProjects(res.projects);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleCreateFormTemplate = (input: {
    name: string;
    description?: string;
    fields: ProjectFormField[];
  }): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.createFormTemplate(input, currentUser);
    setFormTemplates(res.templates);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleUpdateFormTemplate = (
    templateId: string,
    input: { name: string; description?: string; fields: ProjectFormField[] }
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = projectManagementService.updateFormTemplate(templateId, input, currentUser);
    setFormTemplates(res.templates);
    setAuditLogs(auditService.getLogs());
    return res.error ? { error: res.error } : {};
  };

  const handleSetUserPlanningAccess = (
    userId: string,
    authorized: boolean
  ): { error?: string } => {
    if (!currentUser) return { error: 'Session expirée.' };
    const res = storageService.setUserPlanningAccess(userId, authorized, currentUser);
    setPlanningAuthorizedUserIds(res.authorizedUserIds);
    setAuditLogs(auditService.getLogs());
    if (!res.error) setPlanningRevision((r) => r + 1);
    return res.error ? { error: res.error } : {};
  };

  const handlePlanningChanged = () => {
    setPlanningRevision((r) => r + 1);
  };

  if (!currentUser) {
    const needsInitialSetup =
      authService.needsInitialSetup();
    return needsInitialSetup ? (
      <InitialAdminSetupScreen onInitialized={loadUserWorkspace} />
    ) : (
      <LoginScreen onLogin={loadUserWorkspace} />
    );
  }

  const canAccessPlanning = storageService.canUserAccessPlanning(currentUser);
  const safeModule: NavModuleId = canAccessModule(
    currentUser.role,
    activeModule,
    supervisorPermissions,
    canAccessPlanning
  )
    ? activeModule
    : getDefaultModuleForRole(currentUser.role);

  const livePresenceSeconds = shiftState
    ? storageService.computeLivePresenceSeconds(shiftState, nowMs)
    : 0;
  const liveProductiveSeconds = shiftState
    ? storageService.computeLiveProductiveSeconds(shiftState, nowMs)
    : 0;
  const livePauseSeconds = shiftState
    ? storageService.computeLivePauseSeconds(shiftState, nowMs)
    : 0;

  const userSchedule = schedules.find((s) => s.userId === currentUser.id) ?? null;
  const usedPausesToday =
    currentUser.role === 'employee' ? storageService.getUsedPauseSlotsToday(currentUser.id) : {};
  const userOutingRequests = outingRequests.filter((r) => r.userId === currentUser.id);
  const userCorrectionRequests = correctionRequests.filter((r) => r.employeeId === currentUser.id);
  const myLeaves =
    (void planningRevision, void leaves, leaveService.getMyLeaves(currentUser.id));
  const userProjects =
    (void allProjects,
    void employees,
    void teams,
    projectManagementService.getProjectsForUser(currentUser));

  return (
    <AppShell
      currentUser={currentUser}
      supervisorPermissions={supervisorPermissions}
      canAccessPlanning={canAccessPlanning}
      activeModule={safeModule}
      onSelectModule={handleSelectModule}
      onLogout={handleLogout}
    >
      {/* Espace Employé */}
      {currentUser.role === 'employee' && shiftState && (
        <>
          {safeModule === 'employee_home' && (
            <EmployeeDashboard
              user={currentUser}
              shiftState={shiftState}
              schedule={userSchedule}
              activities={activities}
              myLeaves={myLeaves}
              nowMs={nowMs}
              livePresenceSeconds={livePresenceSeconds}
              liveProductiveSeconds={liveProductiveSeconds}
              livePauseSeconds={livePauseSeconds}
              lateToleranceMinutes={adminConfig.lateToleranceMinutes}
              onChangeServiceStatus={handleChangeServiceStatus}
              onSyncPending={handleSyncPending}
              onNavigate={handleSelectModule}
            />
          )}
          {safeModule === 'employee_treatment' && (
            <EmployeeTreatmentView
              shiftState={shiftState}
              nowMs={nowMs}
              projects={userProjects}
              allProjectsCount={allProjects.length}
              lastSavedActivity={lastSavedActivity}
              onStartTreatment={handleStartTreatment}
              onUpdateTimerFields={handleUpdateTimerFields}
              onCompleteTimer={handleCompleteTimer}
              onNavigate={handleSelectModule}
            />
          )}
          {safeModule === 'employee_activities' && (
            <EmployeeActivitiesView
              shiftState={shiftState}
              nowMs={nowMs}
              adminConfig={adminConfig}
              activities={activities}
              usedPausesToday={usedPausesToday}
              outingRequests={userOutingRequests}
              lastSavedActivity={lastSavedActivity}
              onStartPause={handleStartPause}
              onStartOuting={handleStartOuting}
              onUpdateTimerFields={handleUpdateTimerFields}
              onCompleteTimer={handleCompleteTimer}
              onCreateOutingRequest={handleCreateOutingRequest}
              onNavigate={handleSelectModule}
            />
          )}
          {safeModule === 'employee_history' && (
            <EmployeeHistoryView
              user={currentUser}
              activities={activities}
              correctionRequests={userCorrectionRequests}
              projects={allProjects}
              onCreateCorrectionRequest={handleCreateCorrectionRequest}
            />
          )}
          {safeModule === 'employee_stats' && (
            <EmployeeStatsView
              user={currentUser}
              activities={activities}
              qualityControls={qualityControls}
              referenceTimes={referenceTimes}
              projects={allProjects}
              livePresenceSeconds={livePresenceSeconds}
              liveProductiveSeconds={liveProductiveSeconds}
              livePauseSeconds={livePauseSeconds}
            />
          )}
        </>
      )}

      {/* Espace Gestion (Administrateur, Manager, Superviseur) */}
      {currentUser.role !== 'employee' && (
        <>
          {safeModule === 'mgmt_dashboard' && (
            <ManagementDashboard
              user={currentUser}
              employees={employees}
              teams={teams}
              companies={companies}
              qualityControls={qualityControls}
              outingRequests={outingRequests}
              correctionRequests={correctionRequests}
              myLeaves={myLeaves}
              onReviewOutingRequest={handleReviewOutingRequest}
              onNavigate={handleSelectModule}
            />
          )}
          {(safeModule === 'mgmt_employees' || safeModule === 'mgmt_teams') && (
            <EmployeesTeamsView
              mode={safeModule === 'mgmt_teams' ? 'teams' : 'employees'}
              user={currentUser}
              employees={employees}
              teams={teams}
              projects={userProjects}
              companies={companies}
              correctionRequests={correctionRequests}
              qualityControls={qualityControls}
              onCreateAccount={handleCreateAccount}
              onImportEmployeesExcel={handleImportEmployeesExcel}
              onUpdateAccount={handleUpdateAccount}
              onSetAccountStatus={handleSetAccountStatus}
              onSaveTeam={handleSaveTeam}
              onReviewCorrectionRequest={handleReviewCorrectionRequest}
            />
          )}
          {safeModule === 'mgmt_projects' && (
            <ProjectsManagementView
              user={currentUser}
              projects={userProjects}
              formTemplates={formTemplates}
              employees={employees}
              teams={teams}
              onCreateProject={handleCreateProject}
              onUpdateProjectInfo={handleUpdateProjectInfo}
              onToggleProjectActive={handleToggleProjectActive}
              onUpdateProjectAssignments={handleUpdateProjectAssignments}
              onToggleEmployeeProjectAssignment={handleToggleEmployeeProjectAssignment}
              onAddProjectCompany={handleAddProjectCompany}
              onUpdateProjectCompany={handleUpdateProjectCompany}
              onRemoveProjectCompany={handleRemoveProjectCompany}
              onAddProjectTask={handleAddProjectTask}
              onUpdateProjectTask={handleUpdateProjectTask}
              onRemoveProjectTask={handleRemoveProjectTask}
              onPublishProjectFormVersion={handlePublishProjectFormVersion}
              onCreateFormTemplate={handleCreateFormTemplate}
              onUpdateFormTemplate={handleUpdateFormTemplate}
            />
          )}
          {safeModule === 'mgmt_schedules' && (
            <SchedulesOutingsView
              user={currentUser}
              employees={employees}
              schedules={schedules}
              outingRequests={outingRequests}
              canApproveOutings={hasPermission(
                currentUser.role,
                'approve:outings',
                supervisorPermissions
              )}
              onSaveEmployeeSchedule={handleSaveEmployeeSchedule}
              onReviewOutingRequest={handleReviewOutingRequest}
            />
          )}
          {safeModule === 'mgmt_leaves' && leaveService.canUserManageLeaves(currentUser) && (
            <LeavesManagementView
              user={currentUser}
              employees={employees}
              manageableEmployees={leaveService.getManageableEmployeesForLeaves(currentUser)}
              leaves={leaves}
              onCreateLeave={handleCreateLeave}
              onUpdateLeave={handleUpdateLeave}
              onUpdateLeaveStatus={handleUpdateLeaveStatus}
            />
          )}
          {safeModule === 'mgmt_quality' && (
            <QualityControlView
              user={currentUser}
              qualityControls={qualityControls}
              qualityCriteria={qualityCriteria}
              companies={companies}
              projects={qualityControlService.getProjectsForUser(currentUser)}
              employees={employees}
              onEvaluateQc={handleEvaluateQc}
              onAddCriterion={handleAddCriterion}
              onToggleCriterion={handleToggleCriterion}
            />
          )}
          {safeModule === 'mgmt_objectives' && (
            <ObjectivesStatsView
              user={currentUser}
              employees={employees}
              teams={teams}
              companies={companies}
              tasks={tasks}
              projects={allProjects}
              treatmentActivities={treatmentActivities}
              referenceTimes={referenceTimes}
              objectives={objectives}
              qualityControls={qualityControls}
              onSaveReferenceTime={handleSaveReferenceTime}
              onAddObjective={handleAddObjective}
              onDeleteObjective={handleDeleteObjective}
            />
          )}
          {safeModule === 'mgmt_reports' && (
            <ReportsView
              user={currentUser}
              employees={employees}
              teams={teams}
              companies={companies}
              tasks={tasks}
              projects={allProjects}
              qualityControls={qualityControls}
            />
          )}
          {safeModule === 'mgmt_settings' && (
            <SettingsAuditView
              isAdmin={currentUser.role === 'admin'}
              adminConfig={adminConfig}
              supervisorPermissions={supervisorPermissions}
              employees={employees}
              planningAuthorizedUserIds={planningAuthorizedUserIds}
              auditLogs={auditLogs}
              theme={theme}
              onChangeTheme={handleChangeTheme}
              onSaveAdminConfig={handleSaveAdminConfig}
              onSaveSupervisorPermissions={handleSaveSupervisorPermissions}
              onSetUserPlanningAccess={handleSetUserPlanningAccess}
            />
          )}
        </>
      )}

      {safeModule === 'planning' && canAccessPlanning && (
        <PlanningView
          user={currentUser}
          employees={employees}
          revision={planningRevision}
          onPlanningChanged={handlePlanningChanged}
        />
      )}

      {safeModule === 'profile' && (
        <ProfileView
          user={currentUser}
          supervisorPermissions={supervisorPermissions}
          schedule={userSchedule}
          theme={theme}
          onChangeTheme={handleChangeTheme}
        />
      )}
    </AppShell>
  );
}
