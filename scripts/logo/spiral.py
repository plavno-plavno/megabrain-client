# Parametric megabrain logo spiral measured from original logo.png: concentric rings stepping to the adjacent ring in the bottom sector.
import math, sys
CX, CY, STEP, W = 490.0, 490.0, 47.2, 19.0
RINGS = 6
T0, TR0, TR1 = 92.0, 20.0, 170.0   # tail start; transition window to the inner ring (degrees per turn)
T_END = 360*5 + 100.0               # inner end

def smooth(x): return x*x*(3-2*x)

def radius(t):
    k = 0.0
    turn = 0
    while True:
        a = 360*turn + TR0 + 360  # transitions begin on the second turn (the tail completes a full circle)
        b = 360*turn + TR1 + 360
        if t <= a: break
        if t < b: k += smooth((t-a)/(b-a)); break
        k += 1; turn += 1
        if k >= RINGS-1: k = RINGS-1; break
    return STEP*(RINGS - k)

def width(t):
    # tapered tail: width ramps from 0 over the first 55°; inner end is full width
    return W*smooth(min(1, (t-T0)/55.0))

def pts(n=1400):
    out=[]
    for i in range(n+1):
        t=T0+(T_END-T0)*i/n
        r=radius(t); a=math.radians(t)
        out.append((t, CX+r*math.cos(a), CY+r*math.sin(a)))
    return out

def centerline():
    p=pts()
    return "M"+" L".join(f"{x:.1f} {y:.1f}" for _,x,y in p)

def outline():
    p=pts(); L=[]; R=[]
    for i,(t,x,y) in enumerate(p):
        x0,y0=p[max(0,i-1)][1:]; x1,y1=p[min(len(p)-1,i+1)][1:]
        dx,dy=x1-x0,y1-y0; d=math.hypot(dx,dy) or 1
        nx,ny=-dy/d,dx/d; w=width(t)/2
        L.append((x+nx*w,y+ny*w)); R.append((x-nx*w,y-ny*w))
    # rounded inner cap
    t,x,y=p[-1]; w=W/2
    s="M"+" L".join(f"{a:.1f} {b:.1f}" for a,b in L)
    s+=f" A{w} {w} 0 0 1 {R[-1][0]:.1f} {R[-1][1]:.1f}"
    s+=" L"+" L".join(f"{a:.1f} {b:.1f}" for a,b in reversed(R))+" Z"
    return s

if __name__ == "__main__":
    print(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 980" width="980" height="980"><rect width="980" height="980" fill="white"/><path d="{outline()}" fill="#58595b"/></svg>')
