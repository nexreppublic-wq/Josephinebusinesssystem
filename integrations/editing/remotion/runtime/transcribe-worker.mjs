import {readFile,writeFile} from 'node:fs/promises';
import {toCaptions,transcribe} from '@remotion/install-whisper-cpp';

const [configPath,outputPath]=process.argv.slice(2);
const config=JSON.parse(await readFile(configPath,'utf8'));
const whisperCppOutput=await transcribe({inputPath:config.inputPath,whisperPath:config.whisperPath,whisperCppVersion:config.whisperCppVersion,model:config.model,modelFolder:config.modelFolder,tokenLevelTimestamps:true,translateToEnglish:false,language:config.language,printOutput:false});
const {captions}=toCaptions({whisperCppOutput});
await writeFile(outputPath,JSON.stringify({language:whisperCppOutput.result.language,transcript:whisperCppOutput.transcription.map((item)=>item.text).join('').trim(),captions}),'utf8');
