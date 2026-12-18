---
id: ADR-1112
status: accepted
date: 2026-12-19
amends:
  - daemon/adr-247-host-resource-monitor.md
paths:
  - crates/metadata/src/daemon
  - packages/protocol/src/host-monitor.ts
  - apps/mobile/src/host-monitor
  - apps/mobile/src/status-bar
---

# ADR-1112：macOS 主机报告内核内存压力

## 背景

ADR-247 的内存指标沿用 sysinfo 的已用内存，并明确不采集 memory pressure。
macOS 会把空闲内存留作文件缓存，压缩页也计入已用，所以空闲的 Mac 常年显示六七成占用。
这个读数既不能说明是否该关掉别的任务，也和活动监视器里那条用户熟悉的「内存压力」对不上。
需要换成能回答「主机内存是否吃紧」的读数，同时保持 ADR-247 的边界：只读 OS 计数，
不枚举进程，采样频率和缓存不变。

## 决策

- `HostSample` 增加可选字段 `memoryPressurePercent`（0–100）。macOS 的本地采样器读取
  `kern.memorystatus_level`（内核认为的可用内存百分比，也是 `memory_pressure` 命令打印的值），
  压力为 `100 − level`；其他平台以及读取失败时为 `null`。
- 读取通过 `sysctl` crate 完成，只作为 macOS target 依赖引入，以保持 `unsafe_code = "forbid"`。
  OID 在采样器首次初始化时解析，每次采样只多一次 sysctl 读取。
- 客户端有压力值时，在状态栏、紧凑侧栏摘要和详情里把内存指标显示为「内存压力」，
  历史曲线使用同一口径；used / total 字节仍作为说明行保留。没有压力值时（其他平台、旧 daemon）
  维持占用率。字段在协议中为 `optional`，新旧两端可以任意组合。

## 后果

- macOS 用户看到的读数与活动监视器的压力判断一致，空闲机器显示的是低压力，而不是一个偏高的占用率。
- 同一个「内存」位置在不同平台含义不同，标签随之切换，不会把两种口径混在同一个名字下。
- 不采用 `kern.memorystatus_vm_pressure_level`（normal / warn / critical 三档）着色，
  内存指标仍保持中性色；如果以后要按档位着色，可以在同一采样器里增加该读数。
