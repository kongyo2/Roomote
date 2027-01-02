import { RemoteFastAgentInstanceSkillSource } from './fast-agent-instance-skill-source';
import {
  createFastAgentPromptRepositorySkillSource,
  type RemoteFastAgentRepositorySkillSource,
} from './fast-agent-repository-skill-source';
import {
  createFastAgentPromptSettingsSkillSource,
  type RemoteFastAgentSettingsSkillSource,
  type FastAgentSettingsPromptCatalog,
} from './fast-agent-settings-skill-source';
import {
  FAST_AGENT_PACKAGED_SKILL_NAMES,
  type FastAgentSkillListResult,
  type FastAgentSkillSummary,
} from './fast-agent-skill-store';

export type FastAgentPromptSkillCatalog = {
  marketplaceSources: FastAgentSettingsPromptCatalog['marketplaceSources'];
  omittedSkillCount: number;
  skills: FastAgentSkillSummary[];
  warnings: string[];
};

export const FAST_AGENT_PROMPT_SKILL_LIMIT = 64;

type PromptSkillCatalogSources = {
  instanceSkills: Pick<RemoteFastAgentInstanceSkillSource, 'list'>;
  settingsSkills: Pick<
    RemoteFastAgentSettingsSkillSource,
    'listPromptCatalog'
  > & {
    dispose?: () => Promise<void>;
  };
  repositorySkills?: Pick<RemoteFastAgentRepositorySkillSource, 'list'> & {
    dispose?: () => Promise<void>;
  };
};

export function createFastAgentPromptSkillCatalogSources({
  allowedEnvironmentIds,
  userId,
}: {
  allowedEnvironmentIds: string[];
  userId: string;
}): PromptSkillCatalogSources {
  return {
    instanceSkills: new RemoteFastAgentInstanceSkillSource(userId),
    settingsSkills: createFastAgentPromptSettingsSkillSource(
      allowedEnvironmentIds,
    ),
    repositorySkills: createFastAgentPromptRepositorySkillSource(
      allowedEnvironmentIds,
    ),
  };
}

const PACKAGED_SKILL_NAMES = new Set<string>(FAST_AGENT_PACKAGED_SKILL_NAMES);

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function settlePromptSkillSource<T>(
  load: () => Promise<T>,
): Promise<PromiseSettledResult<T>> {
  const [result] = await Promise.allSettled([Promise.resolve().then(load)]);
  return result!;
}

export async function loadFastAgentPromptSkillCatalog(
  sources: PromptSkillCatalogSources,
): Promise<FastAgentPromptSkillCatalog> {
  const [instance, settings, repository] = await Promise.all([
    settlePromptSkillSource(() => sources.instanceSkills.list()),
    settlePromptSkillSource(() => sources.settingsSkills.listPromptCatalog()),
    sources.repositorySkills
      ? settlePromptSkillSource(() => sources.repositorySkills!.list())
      : Promise.resolve<
          PromiseSettledResult<FastAgentSkillListResult> | undefined
        >(undefined),
  ]);

  try {
    if (
      instance.status === 'rejected' &&
      settings.status === 'rejected' &&
      (!repository || repository.status === 'rejected')
    ) {
      const repositoryError = repository
        ? `; repository skills: ${describeError(repository.reason)}`
        : '';
      throw new Error(
        `Instance skills: ${describeError(instance.reason)}; environment skills: ${describeError(settings.reason)}${repositoryError}`,
      );
    }
    const instanceSkills =
      instance.status === 'fulfilled' ? instance.value.skills : [];
    const settingsSkills =
      settings.status === 'fulfilled' ? settings.value.skills : [];
    const repositorySkills =
      repository?.status === 'fulfilled' ? repository.value.skills : [];
    const warnings = [
      ...(instance.status === 'fulfilled'
        ? instance.value.warnings
        : [`Skipped instance skills: ${describeError(instance.reason)}`]),
      ...(settings.status === 'fulfilled'
        ? settings.value.warnings
        : [`Skipped environment skills: ${describeError(settings.reason)}`]),
      ...(repository
        ? repository.status === 'fulfilled'
          ? repository.value.warnings
          : [`Skipped repository skills: ${describeError(repository.reason)}`]
        : []),
    ];
    const visibleInstanceSkills = instanceSkills.filter(
      (skill) => !PACKAGED_SKILL_NAMES.has(skill.name),
    );
    const instanceNames = new Set(
      visibleInstanceSkills.map((skill) => skill.name),
    );
    const visibleSettingsSkills = settingsSkills.filter(
      (skill) =>
        !PACKAGED_SKILL_NAMES.has(skill.name) && !instanceNames.has(skill.name),
    );
    const settingsNames = new Set(
      visibleSettingsSkills.map((skill) => skill.name),
    );
    const skills = [
      ...visibleInstanceSkills,
      ...visibleSettingsSkills,
      ...repositorySkills.filter(
        (skill) =>
          !PACKAGED_SKILL_NAMES.has(skill.name) &&
          !instanceNames.has(skill.name) &&
          !settingsNames.has(skill.name),
      ),
    ].sort((left, right) =>
      left.name === right.name
        ? left.id.localeCompare(right.id)
        : left.name.localeCompare(right.name),
    );
    return {
      marketplaceSources:
        settings.status === 'fulfilled'
          ? settings.value.marketplaceSources
          : [],
      omittedSkillCount: Math.max(
        0,
        skills.length - FAST_AGENT_PROMPT_SKILL_LIMIT,
      ),
      skills: skills.slice(0, FAST_AGENT_PROMPT_SKILL_LIMIT),
      warnings,
    };
  } finally {
    const disposals = [
      sources.settingsSkills.dispose?.(),
      sources.repositorySkills?.dispose?.(),
    ].filter((promise): promise is Promise<void> => Boolean(promise));
    await Promise.allSettled(disposals);
  }
}
