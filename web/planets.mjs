// Analytic ray intersections keep the silhouettes, eclipses and ring occlusion
// correct from either side of the planet. Field coordinates are in world space.
export const planets = `
vec3 lightDir, accent, mantle, shale;
vec3 moonA, moonB, pole;
float radius, moonSize, bandScale;

void systemSetup() {
  float s = seed * 6.283185;
  radius = level == 0 ? .82 : level == 1 ? .77 : .765;
  lightDir = normalize(vec3(-.82+.24*sin(s), .6, .39+.18*cos(s)));
  accent = family==0 ? vec3(.69,.52,1.) : family==1 ? vec3(.28,1.,.93) : vec3(1.,.57,.26);
  mantle = family==0 ? vec3(.52,.25,.87) : family==1 ? vec3(.08,.58,.73) : vec3(.85,.24,.07);
  shale = family==0 ? vec3(.095,.045,.27) : family==1 ? vec3(.02,.125,.25) : vec3(.21,.035,.062);
  // The ring plane, orbital radii and relief vary with the entire provider/model ID.
  pole = normalize(vec3((family==2 ? .39 : family==0 ? -.46 : -.23)+.15*cos(s),
          1.,(family==0 ? -.26 : family==1 ? .33 : .21)+.09*sin(s)));
  moonA = vec3(1.29+.14*sin(s),.36+.23*cos(s),-.34+.4*cos(s));
  moonB = vec3(-1.41+.14*cos(s),-.54+.18*sin(s),.34);
  if (family==2) { moonA.y *= -1.; moonB.y *= -1.; }
  if (level==2) {
    moonA=vec3(1.59,-.57+.22*sin(s),.29);
    moonB=vec3(-1.52,.68+.21*cos(s),-.16);
    if (family==2) { moonA.y *= -1.; moonB.y *= -1.; }
  }
  moonSize = level==0 ? 0. : level==1 ? (family==2 ? .365 : family==1 ? .30 : .23) : .135;
  bandScale=1.0+.1*seed;
}

float sphereHit(vec3 ro, vec3 rd, vec3 center, float r) {
  vec3 m=ro-center;
  float t=dot(rd,m), d=t*t-dot(m,m)+r*r;
  return d>0. && t<0. ? -t-sqrt(d) : 1e4;
}

float penumbra(vec3 p,vec3 ctr,float r) {
  vec3 to=ctr-p;
  float d=dot(to,lightDir);
  return d<0. ? 1. : smoothstep(r-.055,r+.07,length(to-lightDir*d));
}

// Weather bands distort around a vortex in the gas giants' local coordinates.
vec3 giant(vec3 n) {
  float y=dot(n,pole);
  float turbulence=fbm(n*vec3(6.,5.,6.)+seed*9.);
  float billow=fbm(n*21.+turbulence*3.);
  float storm = length(vec2(n.x-.31,y+.185)*vec2(.62,1.45));
  y += .095*(turbulence-.5)+.023*(billow-.5)+.05*sin(32.*storm)*exp(-6.*storm)*max(n.z,0.);
  float layer = noise3(vec3(y*17.,2.,seed*20.));
  float thread = noise3(vec3(y*91.,3.,seed*19.));
  float flow = .46*layer+.27*thread+.27*billow;
  vec3 base = mix(shale,mantle,smoothstep(.2,.56,flow));
  base=mix(base, accent, smoothstep(.44,.69,flow));
  base=mix(base, vec3(1.,.98,.92), .76*smoothstep(.55,.74,flow));
  return base * (.87+.21*sin(y*155.+flow*8.)+.16*thread);
}

// Frost, basalt and ocean use different spatial frequencies and lighting.
vec3 surface(vec3 n, float sun, float night, out vec3 emission, out float gloss) {
  vec3 q=n;
  q.xy=rot(-.36)*q.xy;
  q.xz=rot(seed*6.283)*q.xz;
  vec3 p=q*3.9+vec3(seed*31.,3.16,1.87);
  float coast=fbm(p+fbm(p*1.6)*1.15);
  float detail=fbm(7.*p+coast*3.);
  float fleck=noise3(p*26.);
  float h=coast+.29*(detail-.5)+.066*(fleck-.5);
  emission=vec3(0.);
  gloss=.075;
  if(level==2 && family!=0) return giant(n);
  if(family==2 && level==0) {
    float fissure = abs(h-.49);
    float molten=exp(-fissure*53.) + .42*exp(-fissure*13.);
    emission=vec3(1.42,.195,.018)*molten + vec3(.69,.65,.2)*pow(max(molten-.53,0.),3.);
    return mix(vec3(.075,.026,.057), vec3(.75,.355,.19), smoothstep(.26,.76,detail))*(.56+.84*fleck);
  }
  if(family==1 && level==0) {
    float land=smoothstep(.51,.53,h);
    vec3 sea=mix(vec3(.016,.12,.36),vec3(.04,.9,.86),smoothstep(.37,.52,h));
    vec3 continent=mix(vec3(.10,.45,.42),vec3(.94,.9,.63),smoothstep(.5,.7,h));
    vec3 q2=q*4.+seed;
    float cloud=fbm(q2*vec3(1.,1.64,1.)+2.*fbm(q2.yzx*.97));
    gloss=.65*(1.-land);
    vec3 ground=mix(sea,continent,land);
    return mix(ground,vec3(.98,.99,1.),smoothstep(.54,.7,cloud+.09*detail-.045));
  }
  if(family==0 && level==1) {
    vec3 mineral=mix(vec3(.016,.095,.22),vec3(.085,.86,.62),smoothstep(.32,.65,h));
    float rivers=exp(-abs(coast+.13*detail-.59)*125.);
    emission=vec3(.1,1.,.63)*(rivers*.83+night*.26*smoothstep(.52,.63,h));
    return mix(mineral,vec3(.80,.97,1.),smoothstep(.54,.72,h));
  }
  if(family==2 && level==1) {
    float ridge=.47+.47*sin(72.*h+4.*detail);
    vec3 dune=mix(vec3(.48,.082,.065), vec3(1.,.66,.26),smoothstep(.32,.64,h));
    return mix(dune,vec3(1.,.91,.70),smoothstep(.46,.72,h+.05*ridge))*(.8+.24*ridge);
  }
  // Pale ice sheets reveal dark rifts. The amethyst planet has emissive seams.
  float split = abs(coast-.52+detail*.067);
  vec3 ice = family==1 ? vec3(.69,.98,1.) : level==2 ? vec3(1.,.48,.77) : vec3(.75,.67,1.);
  vec3 rock = mix(shale,ice,smoothstep(.21,.65,h));
  rock=mix(rock, ice+.18,smoothstep(.46,.66,detail)*.53);
  rock*=.66+.58*fleck;
  float cracks=exp(-split*74.);
  emission=accent*cracks*(level==2?1.1:.41);
  return mix(rock, shale, cracks*.87);
}

float ringBands(float r, float footprint) {
  float x=(r-.98)/bandScale;
  float edge=smoothstep(0.,.024,x)*(1.-smoothstep(.80,.87,x));
  float dust=noise3(vec3(27.*x,seed*20.,.16));
  float lines=noise3(vec3(156.*x,seed*31.,.85));
  float gap=(1.-.97*smoothstep(.372,.382,x)*(1.-smoothstep(.422,.434,x)));
  gap*=1.-.88*smoothstep(.635,.64,x)*(1.-smoothstep(.65,.66,x));
  // Average out details finer than a pixel, especially at grazing angles.
  float film=1.-smoothstep(.002,.012,footprint);
  float fine=(lines-.5)*.26+.12*sin(321.*x);
  float coarse=(dust-.5)*.55+.11*sin(39.*x+seed*9.);
  float body=.62+fine*film+coarse*(1.-smoothstep(.014,.08,footprint));
  return clamp(body*edge*gap,0.,1.);
}
vec3 sphereLight(vec3 ro,vec3 rd,vec3 center,float r,float t,bool moon) {
  vec3 hit=ro+rd*t;
  vec3 n=normalize(hit-center);
  float mu=clamp(dot(-rd,n),0.,1.);
  float nl=dot(n,lightDir);
  float day=smoothstep(-.24,.24,nl);
  float sun=sqrt(max(.0,nl));
  float shadow=1.;
  vec3 emission=vec3(0.);
  float gloss=.03;
  vec3 base;
  if(moon) {
    shadow=penumbra(hit,vec3(0.),radius);
    float craters=fbm(n*6.+seed*5.)+.25*noise3(n*34.);
    vec3 col=family==2 ? vec3(.96,.46,.64) : family==0 ? vec3(1.,.78,.54) : vec3(.62,.77,1.);
    base=mix(shale,col,smoothstep(.22,.8,craters));
  } else {
    base=surface(n,sun,1.-day,emission,gloss);
    if(level>0) shadow=penumbra(hit,moonA,moonSize);
    if(level==2) {
      float denom=dot(lightDir,pole);
      if(abs(denom)>.001) {
        float d=-dot(hit,pole)/denom;
        if(d>0.) shadow*=1.-.78*ringBands(length(hit+d*lightDir),.018);
      }
    }
  }
  vec3 lit=base*(.076+1.19*sun*shadow);
  lit+=emission;
  lit+=vec3(1.,.99,.86)*gloss*pow(max(dot(reflect(rd,n),lightDir),0.),46.)*shadow;
  float rim=pow(1.-mu,3.15);
  lit+=accent*(.21+.94*day)*rim*(moon?.67:1.);
  lit+=mix(accent,vec3(1.),.4)*pow(1.-mu,9.)*(.52+day);
  lit+=mantle*pow(1.-mu,1.25)*(.07+.32*day);
  lit+=vec3(.19,.21,.30)*(.24+.76*sun)*smoothstep(.04,.65,n.y)*shadow;
  return lit;
}
vec3 solarSystem(vec3 ro,vec3 rd,vec3 bg) {
  systemSetup();
  float mainHit=sphereHit(ro,rd,vec3(0.),radius);
  float first=level>0 ? sphereHit(ro,rd,moonA,moonSize) : 1e4;
  float second=level>0 ? sphereHit(ro,rd,moonB,level==2?.083:.115) : 1e4;
  float nearest=min(mainHit,min(first,second));
  vec3 axis=ro-rd*dot(ro,rd);
  float height=max(length(axis)-radius,0.);
  float lit=.12+.90*smoothstep(-.45,.95,dot(lightDir,axis)/radius);
  vec3 col=bg+accent*lit*(.57*exp(-32.*height)+.19*exp(-5.*height));
  if (nearest<1e3) {
    if(nearest==mainHit) col=sphereLight(ro,rd,vec3(0.),radius,mainHit,false);
    else if(nearest==first) col=sphereLight(ro,rd,moonA,moonSize,first,true);
    else col=sphereLight(ro,rd,moonB,level==2?.083:.115,second,true);
  }
  if(level==2 && abs(dot(rd,pole))>.0001) {
    float t=-dot(ro,pole)/dot(rd,pole);
    vec3 p=ro+t*rd;
    float r=length(p);
    if(t>0. && t<nearest && r>.91 && r<2.) {
      float pixelWidth=.56*t/(camera.z*resolution.y*abs(dot(rd,pole)));
      float density=ringBands(r,pixelWidth);
      float light=penumbra(p,vec3(0.),radius);
      vec3 ring=mix(mantle,accent,.62+.35*sin(9.*r));
      ring=mix(ring,vec3(1.,.98,.89),.28+.46*density);
      col=mix(col,ring*(.23+light*(.72+.37*density)),density);
      col+=accent*density*density*.2;
    }
  }
  return col;
}
`;
