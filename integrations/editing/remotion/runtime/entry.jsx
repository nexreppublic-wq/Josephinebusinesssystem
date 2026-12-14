import React from 'react';
import {AbsoluteFill,Composition,Img,OffthreadVideo,Sequence,staticFile,useCurrentFrame} from 'remotion';

const Clip=({clip,fps})=>{
  const frame=useCurrentFrame();
  const fade=Math.max(0,clip.transitionFrames??0);
  const opacity=fade===0?1:Math.min(1,frame/fade,(clip.durationFrames-frame)/fade);
  return <OffthreadVideo src={staticFile(clip.src)} startFrom={clip.startFrame} endAt={clip.endFrame} volume={clip.volume} style={{width:'100%',height:'100%',objectFit:'cover',opacity}}/>;
};

const FinalVideo=(props)=>{
  const frame=useCurrentFrame();
  const activeSubtitles=props.subtitles.filter((cue)=>frame>=cue.startFrame&&frame<cue.endFrame);
  const profile=props.renderProfile;
  const ctaActive=Boolean(props.cta&&frame>=props.durationInFrames-props.cta.durationFrames);
  const subtitleBottom=ctaActive?Math.max(profile.subtitleStyle.bottomOffsetPx,profile.safeZone.bottomPx+180):profile.subtitleStyle.bottomOffsetPx;
  const placement={TOP_LEFT:{top:profile.safeZone.topPx,left:profile.safeZone.leftPx},TOP_RIGHT:{top:profile.safeZone.topPx,right:profile.safeZone.rightPx},BOTTOM_LEFT:{bottom:profile.safeZone.bottomPx,left:profile.safeZone.leftPx},BOTTOM_RIGHT:{bottom:profile.safeZone.bottomPx,right:profile.safeZone.rightPx}};
  return <AbsoluteFill style={{backgroundColor:'#000'}}>
    {props.clips.map((clip)=><Sequence key={`${clip.assetVersionId}-${clip.timelineStartFrame}`} from={clip.timelineStartFrame} durationInFrames={clip.durationFrames}><Clip clip={clip} fps={props.fps}/></Sequence>)}
    {profile.logo.kind==='DATA_URI'&&profile.logoPlacement!=='NONE'?<Img src={profile.logo.value} style={{position:'absolute',maxWidth:220,maxHeight:120,...placement[profile.logoPlacement]}}/>:null}
    {activeSubtitles.length?<div style={{position:'absolute',left:Math.max(72,profile.safeZone.leftPx),right:Math.max(72,profile.safeZone.rightPx),bottom:subtitleBottom,display:'flex',flexDirection:'column',alignItems:'center',gap:12,fontFamily:profile.subtitleStyle.fontFamily}}>{activeSubtitles.map((phrase)=><div key={phrase.phraseId} style={{maxWidth:920,padding:'18px 28px 20px',borderRadius:20,backgroundColor:'rgba(2, 8, 17, 0.82)',border:'1px solid rgba(255,255,255,0.52)',boxShadow:'0 10px 34px rgba(0,0,0,0.42)',color:profile.subtitleStyle.textColor,fontSize:profile.subtitleStyle.fontSizePx,fontWeight:profile.subtitleStyle.fontWeight,lineHeight:1.18,textAlign:'center',textShadow:'0 2px 10px rgba(0,0,0,0.8)'}}>{phrase.tokens.map((token,index)=>{const active=frame>=token.startFrame&&frame<token.endFrame;return <span key={`${phrase.phraseId}-${index}`} style={{color:active?profile.subtitleStyle.activeTextColor:profile.subtitleStyle.textColor}}>{token.text}</span>;})}</div>)}</div>:null}
    {ctaActive?<div style={{position:'absolute',left:profile.safeZone.leftPx,right:profile.safeZone.rightPx,bottom:profile.safeZone.bottomPx,backgroundColor:profile.ctaStyle.backgroundColor,color:profile.ctaStyle.textColor,border:`4px solid ${profile.ctaStyle.accentColor}`,borderRadius:profile.ctaStyle.borderRadiusPx,padding:'28px 36px',fontFamily:'Segoe UI',fontSize:46,fontWeight:800,textAlign:'center'}}>{props.cta.text}</div>:null}
    <div style={{position:'absolute',top:profile.safeZone.topPx,left:profile.safeZone.leftPx,color:profile.colors.text,fontFamily:'Segoe UI',fontSize:28,fontWeight:700,textShadow:'0 2px 8px #000'}}>{profile.companyName}</div>
  </AbsoluteFill>;
};

export const RemotionRoot=()=> <Composition id="StudentBrandFinal" component={FinalVideo} width={1080} height={1920} fps={30} durationInFrames={30} defaultProps={{fps:30,durationInFrames:30,clips:[],subtitles:[],renderProfile:{companyName:'Business',logo:{kind:'NONE',value:null},logoPlacement:'NONE',safeZone:{topPx:80,rightPx:64,bottomPx:140,leftPx:64},subtitleStyle:{fontFamily:'Segoe UI',fontSizePx:47,fontWeight:760,textColor:'#FFFFFF',activeTextColor:'#78F7D5',backgroundColor:'#020811',backgroundOpacity:.82,bottomOffsetPx:250},colors:{text:'#FFFFFF'},ctaStyle:{backgroundColor:'#1E3A8A',textColor:'#FFFFFF',accentColor:'#F59E0B',borderRadiusPx:24}},cta:null}} calculateMetadata={({props})=>({durationInFrames:props.durationInFrames,fps:props.fps,width:props.width,height:props.height})}/>;

import {registerRoot} from 'remotion';
registerRoot(RemotionRoot);
