import { storageService } from './storageService';

/** Application boundary for project and project-form management. */
type ProjectManagementAdapter = Pick<typeof storageService,
  | 'getProjects'
  | 'getProjectsForUser'
  | 'getFormTemplates'
  | 'createProject'
  | 'addProjectCompany'
  | 'updateProjectCompany'
  | 'removeProjectCompany'
  | 'addProjectTask'
  | 'updateProjectTask'
  | 'removeProjectTask'
  | 'updateProjectInfo'
  | 'toggleProjectActive'
  | 'updateProjectAssignments'
  | 'toggleEmployeeAssignmentOnProject'
  | 'publishProjectFormVersion'
  | 'createFormTemplate'
  | 'updateFormTemplate'
>;

export function createProjectManagementService(adapter: ProjectManagementAdapter) {
  return {
    getProjects: (...args: Parameters<typeof adapter.getProjects>) => adapter.getProjects(...args),
    getProjectsForUser: (...args: Parameters<typeof adapter.getProjectsForUser>) => adapter.getProjectsForUser(...args),
    getFormTemplates: (...args: Parameters<typeof adapter.getFormTemplates>) => adapter.getFormTemplates(...args),
    createProject: (...args: Parameters<typeof adapter.createProject>) => adapter.createProject(...args),
    addProjectCompany: (...args: Parameters<typeof adapter.addProjectCompany>) => adapter.addProjectCompany(...args),
    updateProjectCompany: (...args: Parameters<typeof adapter.updateProjectCompany>) => adapter.updateProjectCompany(...args),
    removeProjectCompany: (...args: Parameters<typeof adapter.removeProjectCompany>) => adapter.removeProjectCompany(...args),
    addProjectTask: (...args: Parameters<typeof adapter.addProjectTask>) => adapter.addProjectTask(...args),
    updateProjectTask: (...args: Parameters<typeof adapter.updateProjectTask>) => adapter.updateProjectTask(...args),
    removeProjectTask: (...args: Parameters<typeof adapter.removeProjectTask>) => adapter.removeProjectTask(...args),
    updateProjectInfo: (...args: Parameters<typeof adapter.updateProjectInfo>) => adapter.updateProjectInfo(...args),
    toggleProjectActive: (...args: Parameters<typeof adapter.toggleProjectActive>) => adapter.toggleProjectActive(...args),
    updateProjectAssignments: (...args: Parameters<typeof adapter.updateProjectAssignments>) => adapter.updateProjectAssignments(...args),
    toggleEmployeeAssignmentOnProject: (...args: Parameters<typeof adapter.toggleEmployeeAssignmentOnProject>) => adapter.toggleEmployeeAssignmentOnProject(...args),
    publishProjectFormVersion: (...args: Parameters<typeof adapter.publishProjectFormVersion>) => adapter.publishProjectFormVersion(...args),
    createFormTemplate: (...args: Parameters<typeof adapter.createFormTemplate>) => adapter.createFormTemplate(...args),
    updateFormTemplate: (...args: Parameters<typeof adapter.updateFormTemplate>) => adapter.updateFormTemplate(...args),
  };
}

export const projectManagementService = createProjectManagementService(storageService);
