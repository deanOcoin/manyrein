// The camera and rays are in world space. All dust, gas and stellar fields are
// sampled in the galaxy's own frame so they keep their depth as the camera turns.
export const galaxies = `
float gSq(float n) { return n*n; }

// Sparse blue giants and compact star clusters. Anchor them in the disk plane
// in separate cells so they travel with the arms instead of the screen.
float gStars(vec2 p) {
  vec2 cell = floor(p);
  float h = hash21(cell);
  vec2 xy = fract(p) - .22 - .56*fract(h*vec2(41.41, 97.57));
  float d2 = dot(xy,xy);
  return smoothstep(.63, 1., h)*(exp(-110.*d2)*5. + exp(-20.*d2)*.6);
}

vec3 gSpiral(vec3 ro, vec3 rd, vec3 bg) {
  bool bar = family == 1;
  float phase = (bar ? .2 : 2.1) + seed * (bar ? .72 : 5.4);
  float pitch = (bar ? 4.25 : 2.95) + seed*.83;
  vec3 cold = bar ? vec3(.015,.52,.75) : vec3(.36,.095,.94);
  vec3 bright = bar ? mix(vec3(.09,1.12,.82),vec3(.24,.83,1.2),seed)
                    : mix(vec3(1.1,.31,.68),vec3(.52,.42,1.2),seed);
  vec3 hot = bar ? vec3(.77,1.,1.) : vec3(.48,.92,1.);
  vec3 center = ro - rd*dot(ro,rd);
  float impact = length(center);
  if (impact > 3.35) return bg;

  // Intersect a finite cylinder instead of an infinite sheet. This keeps the
  // volume well-conditioned even when looking exactly along the midplane.
  float dz = abs(rd.z) < .00001 ? .00001 : rd.z;
  float t = -ro.z/dz;
  float extent = .19 / abs(dz);
  float a = max(.000001, dot(rd.xy,rd.xy));
  float b = dot(rd.xy,ro.xy);
  float disc = b*b - a*(dot(ro.xy,ro.xy)-5.76);
  float radius = sqrt(max(0.,disc));
  float nearT = max(t-extent, (-b-radius)/a);
  float farT = min(t+extent, (-b+radius)/a);
  float stride = max(0.,farT-nearT)/5.;
  float halo = exp(-.95*impact*impact);
  vec3 color = cold * (.058*halo);
  float bulge = exp(-gSq(impact/.28));
  color += bright*.31*bulge;

  if (stride > 0.) {
    vec3 pos = ro + rd*(farT-.5*stride);
    float depth = min(1.2, stride*3.8);
    for (int i=0; i<5; ++i) {
      vec3 p = pos;
      pos -= rd*stride;
      float r = length(p.xy);
      float fade = 1.-smoothstep(1.15,2.22,r);
      float fall = exp(-.88*r) * fade;
      float height = .054 + .042*exp(-3.*r);
      float layer = exp(-gSq(p.z/height));
      // A straight bar feeds the two main arms of the teal whirlpool.
      float angle = phase + pitch*log(1.+max(.0,r-(bar?.29:.03))*1.75);
      vec2 q = rot(angle)*p.xy;
      vec3 cloud = vec3(q*4.7,p.z*11.+seed*21.);
      float mist = fbm(cloud);
      float grain = noise3(cloud*5.8);
      float n = (mist-.5)*1.72 + (grain-.5)*.28;
      float armPhase = atan(q.y,q.x+.000001)*(bar?2.:3.) + n*1.8;
      float spine = .5+.5*cos(armPhase);
      float arm = spine*spine;
      float lanes = .5+.5*cos(armPhase*3. + mist*14. + r*14.);
      float gas = (.22+1.63*arm)*(.56+.64*lanes)*exp(n*2.15);
      float dust = smoothstep(.42,.74,mist) * gSq(.5+.5*cos(armPhase+.84));
      float knots = smoothstep(.57,.84,mist*.72+grain*.28) * arm;
      float field = depth * fall * layer;
      vec3 light = cold*(.16+.42*gas) + bright*(gas*.55+arm*.4);
      light += hot*(knots*5.4 + arm*arm*grain*.49);
      light += vec3(1.,.36,.21) * smoothstep(.62,.78,mist)*lanes*2.1;
      if (bar) light += vec3(1.,.86,.67)*2.5*exp(-gSq(q.y/.072)-gSq(q.x/.37));
      if (i == 2) {
        // Fade point sources at grazing angles instead of stretching their
        // projected cells into streaks when the view crosses the plane.
        float stars = gStars(p.xy*17. + seed*14.) + .72*gStars(p.xy*30.);
        vec3 stellar = mix(hot,vec3(1.,.5,.22),smoothstep(.51,.76,grain));
        light += stellar * stars*(1.+4.*arm)*smoothstep(.02,.22,abs(dz));
      }
      color *= exp(-field*(.16+7.4*dust));
      color += light*field*(1.-.76*dust);
    }
  }
  color += mix(vec3(1.,.78,.66),vec3(.81,1.,1.),float(bar))
           *(5.2*exp(-gSq(impact/.102)) + .74*exp(-gSq(impact/.235)));
  if (bar) {
    // A compact companion has a separate center above the main disk.
    vec3 satellite = vec3(-1.57-.23*seed,.94,.16+.24*seed);
    vec3 w = ro-satellite;
    vec3 v = w-rd*dot(w,rd);
    float d = length(v);
    if (d < .68) {
      vec2 q = rot(12.*d)*v.xy;
      float streak = exp(-gSq(q.y/.085));
      float plume = (.35+streak)*fbm(vec3(q*15.,v.z*9.));
      color += cold*plume*1.45*exp(-gSq(d/.36));
      color += vec3(.84,1.,.95)*(2.7*exp(-gSq(d/.056))+.45*exp(-gSq(d/.14)));
    }
  }
  return bg + (1.-bg)*(1.-exp(-color*1.48));
}

// Emission in the accretion plane. Narrow radial filaments and a warmer
// approaching limb make the spin visible from either side of the disk.
vec3 gPlasma(float r, vec2 dir, float velocity) {
  float edge = smoothstep(.48,.61,r)*(1.-smoothstep(1.31,2.48,r));
  if (edge <= .0) return vec3(0.);
  vec2 p = rot(r*1.45+seed*5.)*dir;
  float broad = fbm(vec3(p*2.4, r*12.+seed*16.));
  float fine = noise3(vec3(p*8., r*87.+broad*1.5));
  float detail = smoothstep(140.,680.,resolution.y*camera.z);
  float streaks = .5+.5*detail*cos(327.*r + 5.*broad + 2.*fine);
  float light = (.26 + broad*broad*2.7 + fine*.45 + streaks*.3)
                * exp(-1.29*(r-.62)) * edge;
  light *= 1.1+.56*velocity;
  vec3 gas = mix(vec3(1.8,.12+.18*seed,.035),vec3(1.63,.76+.19*seed,.27+.16*seed), smoothstep(.24,1.65,light));
  return gas*light + vec3(.75,.94,1.1)*gSq(max(.0,light-1.06))*.64;
}

vec3 gAccretion(vec3 ro, vec3 rd, vec3 bg) {
  vec3 closest = ro-rd*dot(ro,rd);
  float b = max(.00001,length(closest));
  vec3 radial = closest/b;
  float shadow = .403+.045*seed;
  float delta = b-shadow;
  vec3 color = vec3(.0);
  // The ray bends in the plane of the observer, the hole and the impact
  // vector. Find the angles at which it crosses the disk, including a
  // second, inverted image of its far face near the photon ring.
  float side = ro.z < .0 ? -1. : 1.;
  float phi = atan(-rd.z*side,-radial.z*side+.000001);
  if (phi < asin(min(1.,b/length(ro)))) phi += 2.*PI;
  float bend = .24*shadow/b + .57*log(1.+shadow/max(.0001,delta));
  float warp = 1.+min(bend,4.1)/PI;
  vec3 hit = radial*sin(phi) - rd*cos(phi);
  float speed = dot(vec2(-hit.y,hit.x), rd.xy);
  if (delta > .0) {
    float rear = (phi+PI)/warp;
    if (rear < PI) {
      float r = b/max(.0001,warp*sin(rear));
      color += .67*gPlasma(r,-hit.xy,-speed);
    }
  }
  float visibility = 1.;
  if ((delta > .0 || phi < PI*.5) && phi < PI*warp) {
    float r = b/max(.0001,warp*sin(phi/warp));
    vec3 direct = gPlasma(r,hit.xy,speed);
    visibility = exp(-direct.r*1.8);
    color = color*visibility + direct;
  }
  float glow = exp(-abs(delta)*8.2);
  float rim = exp(-gSq(delta/.012));
  color += visibility*(vec3(1.,.39,.095)*(.57*glow+1.7*rim) + vec3(1.,.9,.58)*rim*rim);
  color += vec3(.25,.047,.008)*exp(-b*1.55)*smoothstep(.0,.14,delta);
  float transmission = smoothstep(-.015,.02,delta);
  return 1. - (1.-bg*transmission)*exp(-color);
}

vec3 galaxy(vec3 ro, vec3 rd, vec3 background) {
  float roll = family == 2 ? .13-seed*.26 : -.28+seed*.14;
  float tilt = family == 2 ? 1.36+seed*.04 : 1.08+seed*.12;
  ro.xy = rot(roll)*ro.xy;
  rd.xy = rot(roll)*rd.xy;
  ro.yz = rot(tilt)*ro.yz;
  rd.yz = rot(tilt)*rd.yz;
  if (family == 2) return gAccretion(ro,rd,background);
  return gSpiral(ro,rd,background);
}
`;
