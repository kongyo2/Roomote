import type {
  CustomAutomationRunWhen,
  CustomAutomationRunWhenJudgmentAnswer,
  CustomAutomationRunWhenOutcome,
} from './custom-automation-run-when';

export const CUSTOM_AUTOMATION_LAUNCH_CRITERIA_OUTCOMES = [
  'passed',
  'skipped',
  'uncertain',
  'unavailable',
  'error',
] as const;

export type CustomAutomationLaunchCriteriaOutcome =
  (typeof CUSTOM_AUTOMATION_LAUNCH_CRITERIA_OUTCOMES)[number];

export type CustomAutomationLaunchCriteriaAnswer = {
  type: 'noul';
  noul: number;
};

export type CustomAutomationLaunchCriteriaSnapshot = {
  launchCriteria?: string;
  runWhen?: CustomAutomationRunWhen;
};

export type CustomAutomationLaunchCriteriaAnswers = {
  criteriaMet?: CustomAutomationLaunchCriteriaAnswer;
  runWhen?: Record<string, CustomAutomationRunWhenJudgmentAnswer>;
};

export type CustomAutomationLaunchCriteriaOutcomes = {
  launchCriteria?: CustomAutomationLaunchCriteriaOutcome;
  runWhen?: CustomAutomationRunWhenOutcome;
};
