import { createContext, useContext } from 'react';

import type { Project, ProjectThread } from '@/api/projects';

/** The project whose conversation is on screen, so that messages can name and open its threads. */
export interface ProjectContext { project: Project; openThread: (id: string) => void }
export const ProjectScope = createContext<ProjectContext | null>(null);
export const useProjectScope = () => useContext(ProjectScope);
/** A thread opens beside the project's chat. */
export const threadPath = (projectId: string, thread: Pick<ProjectThread, 'id'>) => `/projects/${projectId}?thread=${thread.id}`;
