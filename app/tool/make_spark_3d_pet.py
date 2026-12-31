#!/usr/bin/env python3
"""Original, reproducible 3D sparkle sprite pack.

The geometry is a rounded four-lobed implicit solid, ray-cast with an
orthographic camera, animated by rotating and stretching that volume. Normals
are analytic derivatives of the surface. Face paint follows the curved
object, not the screen. Two-sided studio lights and smooth specular/edge
reflection are calculated per surface point. No reference images or upstream
art are used. Dependencies: Python 3, NumPy and Pillow (no GPU/Blender).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from dataclasses import dataclass
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'assets' / 'pets' / 'spark-3d'
SIDE = 192
SCALE = 8
CANVAS = 24
COLS = 6
AA = 2
TIP_ROUND, VALLEY_ROUND, STAR_SLOPE, DEPTH = .085, .17, 1.98, .56
PI = math.pi

@dataclass(frozen=True)
class Pose:
    # Rotation is real 3D; size variation is a small stretch of the volume.
    yaw: float = 0.0
    pitch: float = 0.0
    roll: float = 0.0
    dx: float = 0.0
    dy: float = 0.0
    sx: float = 1.0
    sy: float = 1.0
    eyes: float = 1.0
    look_x: float = 0.0
    look_y: float = 0.0
    mood: str = 'calm'
    effect: str = ''
    phase: float = 0.0

def unit(v):
    a=np.asarray(v,dtype=np.float32)
    return a/np.linalg.norm(a)

def camera(p: Pose):
    cx,sx=np.cos(np.deg2rad(p.pitch)),np.sin(np.deg2rad(p.pitch))
    cy,sy=np.cos(np.deg2rad(p.yaw)),np.sin(np.deg2rad(p.yaw))
    cz,sz=np.cos(np.deg2rad(p.roll)),np.sin(np.deg2rad(p.roll))
    return np.asarray([[cz,-sz,0],[sz,cz,0],[0,0,1]]) @ np.asarray([[cy,0,sy],[0,1,0],[-sy,0,cy]]) @ np.asarray([[1,0,0],[0,cx,-sx],[0,sx,cx]])

def radii(x,y):
    # Rounded *pointed* diamond star, not four rounded cylinders.
    # The unsmoothed outline is a four-point star made of straight sloping
    # sides. Smooth absolute/max operations round only the tips and valleys.
    theta=np.arctan2(y,x)
    co=np.cos(theta); si=np.sin(theta)
    c=np.sqrt(co*co+TIP_ROUND**2)
    s=np.sqrt(si*si+TIP_ROUND**2)
    dc=-co*si/c; ds=co*si/s
    d=np.sqrt((c-s)**2+VALLEY_ROUND**2)
    a=(1+STAR_SLOPE)*.5; b=(1-STAR_SLOPE)*.5
    c0=math.sqrt(1+TIP_ROUND**2); s0=TIP_ROUND
    norm=a*(c0+s0)+b*math.sqrt((c0-s0)**2+VALLEY_ROUND**2)
    den=a*(c+s)+b*d
    derivative=a*(dc+ds)+b*(c-s)*(dc-ds)/d
    return norm/den,-norm*derivative/(den*den)

def volume_terms(x,y,r):
    # Near the face the volume is spherical and smooth; the lobes join the
    # center instead of meeting as four wedges with a visible central seam.
    r2=x*x+y*y
    q=r2/(.31**2)
    exp=np.exp(-q*q)
    weight=1-exp
    inv=1/(r*r)-1
    a=1+weight*inv
    da=exp*2*r2/(.31**4)*inv
    return r2,weight,a,da

def implicit(x,y,z):
    r,_=radii(x,y)
    r2,_,a,_=volume_terms(x,y,r)
    return r2*a+(z/DEPTH)**2-1

def blend(rgb, color, alpha):
    return rgb*(1-alpha[...,None])+np.asarray(color,dtype=np.float32)*alpha[...,None]

def ellipse(x,y,cx,cy,rx,ry):
    return np.sqrt(((x-cx)/rx)**2+((y-cy)/ry)**2)

def soft_edge(distance, sharp=.04):
    return np.clip((1+sharp-distance)/(2*sharp),0,1)

def face(rgb,x,y,z,nz,p):
    # Eyes, blush and mouth are evaluated in object coordinates so the
    # expression curves/occludes correctly when the body tilts.
    front=np.clip((z-.035)/.075,0,1)*np.clip((nz+.15)/.25,0,1)
    for sign in (-1,1):
        ex=sign*.215+p.look_x; ey=.026+p.look_y
        # Scarcely visible rosy cheeks help a warm silhouette at 54dp.
        cheek=np.exp(-((x-sign*.30)/.105)**2-((y+.125)/.056)**2)*front
        rgb=blend(rgb,(.98,.36,.24),.21*cheek)
        if p.mood in ('happy','sleep') or p.eyes<.20:
            arc_y=ey+.024*(1-((x-ex)/.078)**2)
            if p.mood=='sleep': arc_y=ey-.020*(1-((x-ex)/.078)**2)
            a=np.clip((.022-np.abs(y-arc_y))/.012,0,1)*np.clip((.083-np.abs(x-ex))/.014,0,1)*front
            rgb=blend(rgb,(.25,.105,.045),a)
        else:
            ry=.098*max(.24,p.eyes)
            rx=.066 if p.mood!='surprised' else .074
            rr=ellipse(x,y,ex,ey,rx,ry)
            # a very small warm contact shadow and a dark lacquered eye.
            rgb=blend(rgb,(.53,.23,.065),soft_edge(rr/1.17,.095)*front*.37)
            eye=soft_edge(rr,.06)*front
            glaze=np.exp(-((x-ex+.018)/.043)**2-((y-ey+.015)/.066)**2)
            dark=np.stack([.14+.07*glaze,.067+.034*glaze,.034+.018*glaze],axis=-1)
            rgb=rgb*(1-eye[...,None])+dark*eye[...,None]
            glint=soft_edge(ellipse(x,y,ex-.018,ey+ry*.31,.014,.018),.25)*eye
            rgb=blend(rgb,(1,.95,.77),glint*.88)
            if p.mood in ('focus','worried'):
                slope=sign*(.17 if p.mood=='focus' else -.17)
                brow_y=ey+ry+.045+slope*(x-ex)
                brow=np.clip((.012-np.abs(y-brow_y))/.007,0,1)*np.clip((.052-np.abs(x-ex))/.009,0,1)*front
                rgb=blend(rgb,(.55,.26,.06),brow*.75)
    if p.mood=='surprised':
        m=soft_edge(ellipse(x,y,0,-.15,.035,.035),.16)*front
    else:
        width=.082 if p.mood=='happy' else .063
        center=-.145
        curve=center+(.030 if p.mood!='worried' else -.020)*(x/width)**2
        m=np.clip((.013-np.abs(y-curve))/.008,0,1)*np.clip((width-np.abs(x))/.012,0,1)*front
    rgb=blend(rgb,(.40,.15,.046),m*.92)
    return rgb

def render(p: Pose, size=SIDE, aa=AA) -> Image.Image:
    n=size*aa
    img=np.zeros((n,n,4),dtype=np.uint8)
    # Scale body to 160 image pixels; 16px padding on four sides, baseline 22.
    coords=(np.arange(n,dtype=np.float32)+.5-n/2)/(n*(80/192))
    xx,yy=np.meshgrid(coords,-coords)
    matrix=camera(p).astype(np.float32)
    # The back and front of the star are a single continuous volume.
    ls=np.array([p.sx,p.sy,1],dtype=np.float32)
    ax=(xx-p.dx)*matrix[0,0]+(yy-p.dy)*matrix[1,0]
    ay=(xx-p.dx)*matrix[0,1]+(yy-p.dy)*matrix[1,1]
    az=(xx-p.dx)*matrix[0,2]+(yy-p.dy)*matrix[1,2]
    # Bracket first 3D intersection; 32 samples plus 10 binary refinements
    # retain the rounded, thin tips rather than drawing a screen-space outline.
    front=np.zeros((n,n),bool)
    hi=np.full((n,n),1.1,dtype=np.float32)
    lo=np.full((n,n),-1.1,dtype=np.float32)
    previous=1.1
    for depth in np.linspace(1.06,-1.10,32,dtype=np.float32):
        x=(ax+depth*matrix[2,0])/ls[0]
        y=(ay+depth*matrix[2,1])/ls[1]
        z=az+depth*matrix[2,2]
        hit=(implicit(x,y,z)<=0)&~front
        hi[hit]=previous
        lo[hit]=depth
        front|=hit
        previous=depth
    i,j=np.nonzero(front)
    if len(i):
        a,b,c=ax[i,j],ay[i,j],az[i,j]
        h,l=hi[i,j],lo[i,j]
        for _ in range(10):
            d=(h+l)*.5
            x=(a+d*matrix[2,0])/ls[0]; y=(b+d*matrix[2,1])/ls[1]; z=c+d*matrix[2,2]
            inside=implicit(x,y,z)<=0
            l=np.where(inside,d,l); h=np.where(inside,h,d)
        d=(h+l)*.5
        x=(a+d*matrix[2,0])/ls[0]; y=(b+d*matrix[2,1])/ls[1]; z=c+d*matrix[2,2]
        r,dr=radii(x,y)
        r2,weight,a,da=volume_terms(x,y,r)
        normal=np.stack([2*x*(a+r2*da)+2*y*weight*dr/(r**3),2*y*(a+r2*da)-2*x*weight*dr/(r**3),2*z/(DEPTH**2)],axis=-1)/ls
        normal/=np.maximum(1e-5,np.linalg.norm(normal,axis=-1,keepdims=True))
        local_nz=normal[:,2].copy()
        normal=normal@matrix.T
        key=unit((-.55,.72,.78)); fill=unit((.68,.1,.65)); rim=unit((.1,.75,-.6))
        nd=np.maximum(normal@key,0)
        fd=np.maximum(normal@fill,0)
        rd=np.maximum(normal@rim,0)
        spec=np.maximum(normal@unit(key+np.array([0,0,1],dtype=np.float32)),0)
        second=np.maximum(normal@unit(fill+np.array([0,0,1],dtype=np.float32)),0)
        # Warm amber shadows and pearly golden body. Large soft key reflection
        # plus small tight glint give a rounded clay/gloss material, not flat art.
        illum=np.clip(.12+.80*nd+.19*fd,0,1)
        shadow=np.asarray((.72,.37,.078),np.float32)
        gold=np.asarray((1.0,.80,.36),np.float32)
        rgb=shadow+(gold-shadow)*illum[:,None]
        rgb+=np.asarray((.14,.15,.12))*((spec**10)*.95)[:,None]
        rgb+=np.asarray((.12,.13,.11))*((spec**50)*.95)[:,None]
        rgb+=np.asarray((.15,.105,.035))*((second**32)*.44)[:,None]
        rgb+=np.asarray((.12,.11,.045))*((rd**4)*.85)[:,None]
        # Fine diffuse bounce on the lower edge instead of a black halo.
        rgb+=np.asarray((.07,.035,.012))*(np.maximum(-normal[:,1],0)**2)[:,None]
        rgb=face(np.clip(rgb,0,1),x,y,z,local_nz,p)
        img[i,j,:3]=np.uint8(np.clip(rgb*255+.5,0,255))
        img[i,j,3]=255
    rgba=Image.fromarray(img,'RGBA')
    decorate(rgba,p)
    if aa>1:
        rgba=rgba.resize((size,size),Image.Resampling.LANCZOS)
    return rgba

def decorate(image: Image.Image,p: Pose):
    # Small procedural particles are part of a few real state-specific frames;
    # not a second background, border, text overlay or hardcoded UI indicator.
    if not p.effect:return
    n=image.width; k=n/192
    layer=Image.new('RGBA',image.size,(0,0,0,0)); d=ImageDraw.Draw(layer)
    def orb(x,y,r,alpha=255,pink=False):
        x*=k;y*=k;r*=k
        if r<.5:return
        d.ellipse((x-r,y-r,x+r,y+r),fill=(211,107,38,alpha) if pink else (235,145,35,alpha))
        d.ellipse((x-.75*r,y-.85*r,x+.55*r,y+.58*r),fill=(255,169,101,alpha) if pink else (255,205,90,alpha))
        d.ellipse((x-.55*r,y-.65*r,x-.15*r,y-.25*r),fill=(255,245,207,alpha))
    def star(x,y,r,alpha=230):
        pts=[]
        for i in range(8):
            a=i*PI/4; v=r if i%2==0 else r*.27
            pts.append(((x+v*math.cos(a))*k,(y+v*math.sin(a))*k))
        d.polygon(pts,fill=(255,194,65,alpha))
        d.ellipse(((x-r*.19)*k,(y-r*.19)*k,(x+r*.19)*k,(y+r*.19)*k),fill=(255,245,194,alpha))
    t=p.phase
    if p.effect=='think':
        for ii,(x,y) in enumerate([(150,42),(162,30),(170,15)]):
            pulse=.5+.5*math.sin(t*2*PI-ii*.8)
            orb(x,y,2.1+1.5*pulse,130+int(110*pulse))
    elif p.effect=='work':
        a=2*PI*t
        orb(151+9*math.cos(a),54+11*math.sin(a),3.3,230)
        star(36,41,3.3+1.5*(.5+.5*math.sin(a)),210)
    elif p.effect=='juggle':
        a=2*PI*t
        orb(143+15*math.sin(a),33+9*math.cos(a),4.5)
        orb(47-13*math.sin(a),42-10*math.cos(a),4.2)
    elif p.effect=='joy':
        pulse=.55+.45*math.sin(PI*t)
        star(153,29,6*pulse);star(37,37,4.6*pulse)
    elif p.effect=='error':
        orb(157,37,4.5,210,True)
    elif p.effect=='sleep':
        orb(150,36,3+1.1*math.sin(t*2*PI),132)
        orb(161,23,2+1.1*math.sin(t*2*PI+.8),100)
    elif p.effect=='carry':
        orb(109,152,5.3,220)
    image.alpha_composite(layer)

def pose(name,i,n):
    # Cyclic samples exclude a duplicated final frame; non-loop reactions
    # begin and end near neutral, for smooth hand-off to the normal mood.
    t=i/n
    a=2*PI*t; s=math.sin(a); c=math.cos(a)
    if name=='idle':
        return Pose(yaw=3*s, pitch=1.2*s, dy=.025*s, sx=1+.008*s,sy=1+.015*s,eyes=.09 if i==n-2 else 1)
    if name=='idle-look':
        return Pose(yaw=14*s,roll=3*s,look_x=.026*s,eyes=.12 if i==n-2 else 1)
    if name=='thinking':
        return Pose(yaw=8*s,roll=-7+2*s,pitch=-9,dy=.025*s,look_x=.015,look_y=.032,
                    mood='focus',effect='think',phase=t)
    if name=='working':
        return Pose(yaw=8*s,roll=4*s,dy=.055*abs(s),sx=1-.035*abs(s),sy=.98+.035*abs(s),
                    eyes=.78,mood='focus',effect='work',phase=t)
    if name=='juggling':
        return Pose(yaw=15*s,roll=8*s,dy=.075*abs(s),sx=1-.025*abs(s),sy=1+.025*abs(s),mood='happy',effect='juggle',phase=t)
    if name=='sweeping':
        return Pose(yaw=9*s,roll=-11*s,dx=.045*s,dy=.022*abs(s),mood='happy',effect='joy',phase=t)
    if name=='notification':
        u=math.sin(PI*i/(n-1))
        return Pose(dy=.10*u,sy=1+.035*u,roll=5*s,eyes=1.1,mood='surprised' if u>.6 else 'calm',effect='joy',phase=i/(n-1))
    if name=='attention':
        u=math.sin(PI*i/(n-1))
        return Pose(pitch=-7*u,roll=4*s,dy=.038*u,eyes=1.0,look_y=.02*u,effect='think',phase=t)
    if name=='error':
        return Pose(yaw=8*s,roll=-7+4*s,dy=-.02,eyes=.72,mood='worried',effect='error',phase=t)
    if name=='carrying':
        return Pose(yaw=5*s,roll=3*s,dy=-.015+.018*s,sy=.94,eyes=.82,effect='carry',phase=t)
    if name=='sleeping':
        return Pose(roll=-6,dy=-.045+.028*s,sy=.90+.015*s,sx=1.04,eyes=0,mood='sleep',effect='sleep',phase=t)
    if name=='waking':
        u=i/(n-1); b=math.sin(PI*u)
        return Pose(roll=-6*(1-u),dy=-.045*(1-u)+.086*b,sy=.90+.10*u,
                    eyes=max(.08,u),mood='sleep' if u<.25 else 'calm',effect='joy' if b>.4 else '',phase=u)
    if name in ('content','tickle','tap-left','tap-right','annoyed','drag','drop'):
        u=i/(n-1); b=math.sin(PI*u)
        if name=='drag':return Pose(roll=14*s,eyes=1.1,mood='surprised')
        if name=='drop':return Pose(sx=1+.10*b,sy=1-.12*b,dy=-.045*b,eyes=.35+.65*abs(c))
        if name=='annoyed':return Pose(roll=9*b,yaw=8*b,eyes=.65,mood='worried')
        if name=='tickle':return Pose(roll=15*math.sin(2*a)*b, yaw=10*s*b,
            dy=.11*b, sx=1+.03*s*b, sy=1-.04*s*b,
            mood='happy' if b>.2 else 'calm',effect='joy' if b>.18 else '',phase=u)
        if name=='content':return Pose(roll=3*s, pitch=-5*b,dy=.027*b,sx=1+.01*b,sy=1-.015*b,
            mood='happy' if b>.2 else 'calm',phase=u)
        side=-1 if name=='tap-left' else 1 if name=='tap-right' else 0
        return Pose(roll=side*14*b+3*s,yaw=side*11*b,dy=.075*b,sx=1-.025*b,sy=1+.03*b,
                    mood='happy' if b>.25 else 'calm', effect='joy' if b>.22 else '',phase=u)
    raise ValueError(name)

SPECS={
 'idle':(10,145,True),'idle-look':(8,140,False),'thinking':(10,125,True),'working':(10,100,True),
 'juggling':(10,100,True),'sweeping':(8,115,False),'notification':(8,105,False),'attention':(8,120,False),
 'error':(8,120,False),'carrying':(8,120,False),'sleeping':(10,190,True),'waking':(8,125,False),
 'content':(8,125,False),'tickle':(8,95,False),'tap-left':(8,90,False),'tap-right':(8,90,False),
 'annoyed':(8,125,False),'drag':(6,110,True),'drop':(8,95,False),
}
STATES={
 'idle':['idle','idle-look'],'thinking':['thinking'],'working':['working'],
 'juggling':['juggling'],'sweeping':['sweeping'],'notification':['notification'],
 'attention':['attention'],'error':['error'],'carrying':['carrying'],'sleeping':['sleeping'],'waking':['waking'],
}
REACTIONS={'content':['content'],'tickle':['tickle'],'tapLeft':['tap-left'],'tapRight':['tap-right'],
           'annoyed':['annoyed'],'drag':['drag'],'drop':['drop']}
BOX={'x':0,'y':0,'w':CANVAS,'h':CANVAS}
def write_pack(out: Path, preview: Path | None, only: set[str] | None = None):
    out.mkdir(parents=True,exist_ok=True)
    animations={}
    if preview: preview.mkdir(parents=True,exist_ok=True)
    for name,(n,ms,loop) in SPECS.items():
        cols=min(n,COLS)
        rows=math.ceil(n/cols)
        if only is None or name in only:
            frames=[render(pose(name,i,n)) for i in range(n)]
            atlas=Image.new('RGBA',(cols*SIDE,rows*SIDE),(0,0,0,0))
            for i,frame in enumerate(frames): atlas.paste(frame,((i%cols)*SIDE,(i//cols)*SIDE))
            atlas.save(out/f'{name}.png',compress_level=8)
            if preview:
                frames[0].save(preview/f'{name}.png')
                # Preview GIF on light parchment, not the shipped transparent sprite atlas.
                tiles=[]
                for f in frames:
                    tile=Image.new('RGBA',f.size,(249,247,242,255));tile.alpha_composite(f)
                    tiles.append(tile.convert('RGB'))
                tiles[0].save(preview/f'{name}.gif',save_all=True,append_images=tiles[1:],duration=ms,loop=0,optimize=True)
            print(name,n,atlas.size,(out/f'{name}.png').stat().st_size,flush=True)
        elif not (out/f'{name}.png').exists():
            raise FileNotFoundError(f'{name}.png: run without --only first')
        animations[name]={'sheet':f'{name}.png','frameW':SIDE,'frameH':SIDE,'cols':cols,'box':BOX,
                          'loop':loop,'ms':ms*n,'frames':[{'i':i,'ms':ms} for i in range(n)]}
    pack={'schema':1,'id':'spark-3d','name':'小星 · 3D','author':'1846702260-ops',
          'license':'本仓自有 · AGPL-3.0','source':'tool/make_spark_3d_pet.py (original 3D implicit surface, no upstream imagery)',
          'pixelArt':False,'scale':SCALE,'canvas':{'w':CANVAS,'h':CANVAS},
          'anchor':{'x':12,'baseline':22},
          'contentBox':{'x':2,'y':2,'w':20,'h':20},
          'hitBoxes':{'default':{'x':4,'y':3,'w':16,'h':18},'wide':{'x':2,'y':2,'w':20,'h':20},
                      'sleeping':{'x':4,'y':5,'w':16,'h':16},
                      'wideAnims':['working','juggling','waking','drag'],'sleepingAnims':['sleeping']},
          'animations':animations,'states':STATES,'reactions':REACTIONS,
          'idlePool':{'anims':[{'anim':'idle-look','ms':1120,'weight':.35}],
                      'everyMs':{'mean':90000,'min':40000,'max':180000}},
          'timings':{'minDisplay':900,'autoReturn':2400,'playMs':{'content':1000,'tickle':760}},
          'sleep':{'afterMs':90000},'roam':{'flip':False}}
    (out/'pack.json').write_text(json.dumps(pack,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out',type=Path,default=OUT)
    p.add_argument('--preview-dir',type=Path)
    p.add_argument('--sample',action='store_true',help='render one original pose only')
    p.add_argument('--only',nargs='+',choices=list(SPECS),help='regenerate named sheets from an existing full pack')
    args=p.parse_args()
    if args.sample:
        args.out.mkdir(parents=True,exist_ok=True)
        for label,pose_ in [('front',Pose()),('threequarter',Pose(yaw=25,pitch=-4,roll=5)),('smile',Pose(mood='happy',roll=-8,dy=.04,effect='joy',phase=.6))]:
            render(pose_,size=384).save(args.out/f'{label}.png')
    else:
        write_pack(args.out,args.preview_dir,set(args.only) if args.only else None)
if __name__=='__main__':main()
