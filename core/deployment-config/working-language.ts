export type WorkingLanguage = "zh" | "en";
export function explicitWorkingLanguage(text: string): WorkingLanguage | null {
  const matches = [...text.matchAll(/(?:请)?(?:用|使用|以)(英文|英语|中文|华语)(?:写|输出|生成|回复|制作|撰写)?|(?:write|generate|respond|reply|create|produce)(?:[^.!?。\n]{0,45}?)\bin\s+(english|chinese|mandarin)|(?:output|working|response)\s+language\s*[:=]\s*(zh|en|english|chinese)/gi)];
  const match=matches.at(-1); if(!match) return null;
  return /英文|英语|english|^en$/i.test(match[1]??match[2]??match[3]??"")?"en":"zh";
}
export function normalizeWorkingLanguage(value: unknown): WorkingLanguage | null {
  if(typeof value!=="string") return null;
  return /^(zh(?:-.+)?|chinese|mandarin|中文)$/i.test(value)?"zh":/^(en(?:-.+)?|english|英文)$/i.test(value)?"en":null;
}
export function resolveWorkingLanguage(input:{ instruction:string; taskLanguage?:unknown; campaignLanguage?:unknown;
  defaultLanguage:"AUTO"|WorkingLanguage; userRequest:string }) {
  const explicit=explicitWorkingLanguage(input.instruction);
  const task=normalizeWorkingLanguage(input.taskLanguage);
  const campaign=normalizeWorkingLanguage(input.campaignLanguage);
  return explicit?{language:explicit,source:"EXPLICIT_TASK" as const}:task?{language:task,source:"TASK" as const}
    :campaign?{language:campaign,source:"CAMPAIGN" as const}:input.defaultLanguage!=="AUTO"?{language:input.defaultLanguage,source:"DEPLOYMENT_SETTING" as const}
    :{language:/[\u3400-\u9fff]/.test(input.userRequest)?"zh" as const:"en" as const,source:"USER_REQUEST" as const};
}
