-- One Redis primary. Read every policy before writing any quota.
local clock=redis.call('TIME')
local now=clock[1]*1000+math.floor(clock[2]/1000)
local rules=cjson.decode(ARGV[1])
local budget=tonumber(ARGV[2])
local plans={}
local retry,delay,limit,left,reset=0,0,0,math.huge,0
for i,p in ipairs(rules) do
  local key,log=KEYS[i*2-1],KEYS[i*2]
  local prev=redis.call('HMGET',key,'t','v')
  local last=tonumber(prev[1]) or now
  local t=math.max(last,now)
  local v=tonumber(prev[2]) or 0
  local q,w=p.quota,p.windowMs
  if p.override and now>=p.override.start and now<p.override.endMs then q=p.override.quota end
  local cap,remaining,wait,ttl,blocked=q,0,0,w,false
  local cutoff=nil
  if p.algorithm=='fixed' then
    if math.floor(last/w)~=math.floor(t/w) then v=0 end
    wait=w-t%w
    ttl=wait
    blocked=v>=q
    v=v+1
    remaining=q-v
  elseif p.algorithm=='sliding' then
    cutoff=t-w
    local expired=redis.call('ZCOUNT',log,'-inf',cutoff)
    local n=redis.call('ZCARD',log)-expired
    blocked=n>=q
    local rank=expired+math.max(0,n-q)
    local oldest=redis.call('ZRANGE',log,rank,rank,'WITHSCORES')
    wait=(tonumber(oldest[2]) or t)+w-t
    remaining=q-n-1
  elseif p.algorithm=='token' then
    cap=p.capacity
    local max=cap*w
    v=math.min(max,(prev[2] and v or max)+(t-last)*q)
    blocked=v<w
    if not blocked then v=v-w end
    remaining=math.floor(v/w)
    wait=math.ceil((w-v%w)/q)
    ttl=math.ceil(max/math.min(q,p.quota,p.override and p.override.quota or q))
  else
    cap=p.capacity
    local step=math.ceil(w/q)
    local d=math.max(0,v-now)
    local bound=math.min(cap*step,math.ceil(math.min(budget,p.maxWaitMs))-1)
    blocked=d>bound
    delay=d
    wait=blocked and math.max(1,d-bound) or step
    remaining=cap-math.ceil(d/step)
    v=math.max(t,v)+step
    ttl=v-t
  end
  if p.algorithm~='leaky' then wait=wait+t-now end
  if blocked and wait>retry then
    retry,limit=wait,cap
  elseif not blocked and retry==0 and remaining<left then
    limit,left,reset=cap,remaining,wait
  end
  plans[i]={key=key,log=log,t=t,v=v,ttl=ttl+t-now,cutoff=cutoff}
end
if retry>0 then return {0,limit,0,retry,0} end
for _,a in ipairs(plans) do
  if a.cutoff then
    redis.call('ZREMRANGEBYSCORE',a.log,'-inf',a.cutoff)
    redis.call('ZADD',a.log,a.t,ARGV[3])
    redis.call('PEXPIRE',a.log,a.ttl)
  end
  redis.call('HSET',a.key,'t',a.t,'v',a.v)
  redis.call('PEXPIRE',a.key,a.ttl)
end
return {1,limit,left,reset,delay}
