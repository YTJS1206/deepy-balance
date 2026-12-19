/**
 * Deepy 余额：在输入框工具栏右侧显示 DeepSeek 账户余额。
 *
 * 数据来源是 DSH 已有的账户 Remote（remote.account.getBalance），
 * 与「设置 → 账户」里显示余额用的是同一个接口；登录态来自 accountUi 服务。
 *
 * 行为约定：
 * - 进页面读一次；之后每 30 秒自动读；窗口重新聚焦时读（3 秒节流）
 * - 切换会话只是输入框重新挂载，50 秒内读过就复用缓存，不再请求、不闪
 * - 单次刷新最多等 3 秒，超时就结束转圈；成功时直接回余额，失败才提示
 */
window.__ModuleLoader__.load({
  id: '@local/deepy-balance',
  factory(require) {
    const React = require('react')
    const NS = 'deepy.balance'
    const REFRESH_TIMEOUT_MS = 3000
    const CACHE_FRESH_MS = 25000
    const AUTO_THROTTLE_MS = 3000

    const LOCALES = {
      zh: {
        label: '余额',
        loading: '余额读取中',
        failed: '余额读取失败',
        signedOut: '登录后显示余额',
        bonus: '赠送',
        refresh: '点击刷新余额',
        refreshing: '刷新中',
        refreshFailed: '刷新失败',
        title: 'DeepSeek 账户余额',
      },
      en: {
        label: 'Balance',
        loading: 'Reading balance',
        failed: 'Balance unavailable',
        signedOut: 'Sign in to see balance',
        bonus: 'Bonus',
        refresh: 'Click to refresh',
        refreshing: 'Refreshing',
        refreshFailed: 'Refresh failed',
        title: 'DeepSeek account balance',
      },
    }

    /** 按 DSH 设置页同样的规则格式化金额：两位小数，不足一分显示 <0.01。 */
    function formatAmount(raw, symbol) {
      const value = Number(raw)
      if (!Number.isFinite(value)) return symbol + String(raw)
      if (value === 0) return symbol + '0.00'
      if (value < 0) return '-' + symbol + (value > -0.01 ? '0.01' : Math.abs(value).toFixed(2))
      if (value < 0.01) return '<' + symbol + '0.01'
      return symbol + value.toFixed(2)
    }

    function symbolOf(currency) {
      return currency === 'USD' ? '$' : '¥'
    }

    function walletsText(wallets) {
      if (!Array.isArray(wallets) || wallets.length === 0) return ''
      return wallets.map((wallet) => formatAmount(wallet.balance, symbolOf(wallet.currency))).join(' / ')
    }

    /** 读这个会话当前选的模型（provider / model）。读不到返回 null。 */
    function readSelection(props) {
      try {
        const directory = props.getModelDirectory ? props.getModelDirectory(props.sessionId) : undefined
        const snap = directory && directory.store ? directory.store.getSnapshot() : undefined
        const current = snap && snap.current
        if (!current || typeof current.provider !== 'string') return null
        const group = (snap.groups || []).find((item) => item.id === current.provider)
        return {
          provider: current.provider,
          providerName: (group && group.name) || current.provider,
          model: current.model,
        }
      } catch {
        return null
      }
    }

    const loadingState = { key: 'deepseek-account', providerName: 'DeepSeek', status: 'loading', wallets: [], bonus: [], signedOut: false }
    // 跨挂载共享的余额缓存：切换会话时直接复用，不重新请求
    const balanceCache = { state: loadingState, at: 0, listeners: new Set() }

    function publish(next) {
      balanceCache.state = next
      balanceCache.at = Date.now()
      for (const listener of balanceCache.listeners) listener(next)
    }

    function withTimeout(promise, ms) {
      let timer = null
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('deepy-balance: timeout')), ms)
      })
      return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer) })
    }

    function BalanceChip(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const [state, setState] = React.useState(balanceCache.state)
      const [hover, setHover] = React.useState(false)
      const [refreshing, setRefreshing] = React.useState(false)
      const [flash, setFlash] = React.useState(null)
      const busyRef = React.useRef(false)
      const flashTimerRef = React.useRef(null)
      const propsRef = React.useRef(props)
      const lastRefreshRef = React.useRef(0)
      propsRef.current = props
      const selectionRef = React.useRef(null)
      const [selection, setSelection] = React.useState(null)

      React.useEffect(() => {
        const sync = () => {
          const next = readSelection(propsRef.current)
          selectionRef.current = next
          setSelection(next)
        }
        sync()
        let off
        try {
          const directory = propsRef.current.getModelDirectory
            ? propsRef.current.getModelDirectory(propsRef.current.sessionId)
            : undefined
          if (directory && directory.store && typeof directory.store.subscribe === 'function') {
            off = directory.store.subscribe(sync)
          }
        } catch {
          off = undefined
        }
        return () => { if (typeof off === 'function') off() }
      }, [props.sessionId])

      React.useEffect(() => {
        const listener = (next) => { setState(next) }
        balanceCache.listeners.add(listener)
        setState(balanceCache.state)
        return () => { balanceCache.listeners.delete(listener) }
      }, [])

      const showFlash = React.useCallback((kind) => {
        setFlash(kind)
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
        flashTimerRef.current = setTimeout(() => { setFlash(null); flashTimerRef.current = null }, 1500)
      }, [])

      const refresh = React.useCallback(async (manual) => {
        if (busyRef.current) return
        // 自动刷新（定时/聚焦）加节流，手动点击不受限制
        if (!manual && Date.now() - lastRefreshRef.current < AUTO_THROTTLE_MS) return
        lastRefreshRef.current = Date.now()
        busyRef.current = true
        setRefreshing(true)
        let ok = false
        const sel = selectionRef.current
        const providerKey = sel ? sel.provider : 'deepseek-account'
        const providerName = sel ? sel.providerName : 'DeepSeek'
        try {
          const current = propsRef.current
          if (providerKey === 'deepseek-account') {
            const view = current.getAccountView ? current.getAccountView() : undefined
            if (view && view.status !== 'credential-stored') {
              publish({ key: providerKey, providerName, status: 'signedOut', wallets: [], bonus: [], signedOut: true })
              return
            }
            const metadata = current.clientMetadata()
            // 单次请求最多等 3 秒，超时当作失败，不无限转圈
            const result = await withTimeout(current.getBalance(metadata), REFRESH_TIMEOUT_MS)
            if (!result || !result.ok || !result.value || result.value.status !== 'ready') {
              publish({ key: providerKey, providerName, status: 'failed', wallets: [], bonus: [], signedOut: false })
              return
            }
            ok = true
            publish({
              key: providerKey,
              providerName,
              status: 'ready',
              wallets: result.value.value || [],
              bonus: (result.value.bonusWallets || []).filter((wallet) => Number(wallet.balance) > 0),
              signedOut: false,
            })
            return
          }
          // 第三方供应商：走本机 18769 的余额代理
          const result = await withTimeout(current.getProviderBalance(providerKey), REFRESH_TIMEOUT_MS)
          if (!result || !result.ok || !Number.isFinite(Number(result.balance))) {
            publish({ key: providerKey, providerName, status: 'failed', wallets: [], bonus: [], signedOut: false })
            return
          }
          ok = true
          publish({
            key: providerKey,
            providerName,
            status: 'ready',
            wallets: [{ balance: Number(result.balance), currency: result.currency || 'USD' }],
            bonus: [],
            signedOut: false,
            planName: result.planName,
          })
        } catch (error) {
          publish({ key: providerKey, providerName, status: 'failed', wallets: [], bonus: [], signedOut: false })
        } finally {
          busyRef.current = false
          setRefreshing(false)
          // 成功时直接回余额，不弹「已刷新」；只有失败才给提示
          if (manual && !ok) showFlash('fail')
          // 查的过程中供应商又换了：按最新的再查一次
          const latest = selectionRef.current ? selectionRef.current.provider : 'deepseek-account'
          if (latest !== providerKey) setTimeout(() => { void refresh(false) }, 0)
        }
      }, [showFlash])

      const selectionKey = selection ? selection.provider : 'deepseek-account'
      React.useEffect(() => {
        // 刚读过（比如刚切换过会话）就直接用缓存，不再请求；换了供应商要重新读
        if (balanceCache.state.key !== selectionKey) lastRefreshRef.current = 0
        if (balanceCache.state.key !== selectionKey || Date.now() - balanceCache.at > CACHE_FRESH_MS) void refresh(false)
        const timer = setInterval(() => { void refresh(false) }, 30000)
        const onFocus = () => { void refresh(false) }
        window.addEventListener('focus', onFocus)
        return () => {
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
        }
      }, [refresh, selectionKey])

      const primary = state.status === 'ready' ? walletsText(state.wallets) : ''
      const bonus = state.status === 'ready' && state.bonus.length > 0 ? walletsText(state.bonus) : ''
      let text = primary
      if (state.status === 'loading') text = t('loading')
      else if (state.status === 'signedOut') text = t('signedOut')
      else if (state.status === 'failed') text = (state.key && state.key !== 'deepseek-account' && state.providerName ? state.providerName + ' ' : '') + t('failed')
      else if (bonus) text = primary + ' (+' + bonus + ' ' + t('bonus') + ')'

      let feedback = null
      if (refreshing) feedback = t('refreshing')
      else if (flash === 'fail') feedback = t('refreshFailed')

      const providerLabel = state.providerName || (state.key && state.key !== 'deepseek-account' ? state.key : 'DeepSeek')
      const title = state.status === 'ready'
        ? providerLabel + ' ' + t('label') + '：' + [primary, bonus ? t('bonus') + ' ' + bonus : ''].filter(Boolean).join('，') + '\n' + t('refresh')
        : text + '\n' + t('refresh')

      const spinStyle = { display: 'inline-block', animation: 'deepy-balance-spin 900ms linear infinite' }
      const flashColor = flash === 'fail' ? '#ff6b6b' : (refreshing ? 'var(--dsw-alias-text-primary, inherit)' : undefined)

      return React.createElement(React.Fragment, null,
        React.createElement('style', { key: 'deepy-balance-style' },
          '@keyframes deepy-balance-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}'),
        React.createElement('button', {
          type: 'button',
          title,
          'aria-label': title,
          'aria-busy': refreshing ? 'true' : 'false',
          onClick: () => { void refresh(true) },
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            height: '24px',
            minWidth: '64px',
            justifyContent: 'center',
            maxWidth: '260px',
            padding: '0 8px',
            marginRight: '2px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            border: '1px solid ' + (hover ? 'var(--dsw-alias-border-secondary, rgba(255,255,255,0.28))' : 'var(--dsw-alias-border-secondary, rgba(255,255,255,0.16))'),
            borderRadius: '999px',
            background: hover ? 'var(--dsw-alias-bg-tertiary, rgba(255,255,255,0.1))' : 'var(--dsw-alias-bg-secondary, rgba(255,255,255,0.06))',
            color: flashColor || 'var(--dsw-alias-text-secondary, inherit)',
            fontSize: '12px',
            lineHeight: '1',
            cursor: 'pointer',
            fontVariantNumeric: 'tabular-nums',
            transition: 'background 120ms ease, border-color 120ms ease, color 160ms ease',
          },
        },
          feedback !== null
            ? [
                refreshing
                  ? React.createElement('span', { key: 'spin', style: spinStyle, 'aria-hidden': true }, '⟳')
                  : React.createElement('span', { key: 'tick', 'aria-hidden': true }, '✕'),
                React.createElement('span', { key: 'text' }, feedback),
              ]
            : text,
        ))
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.account', 'accountUi', 'modelDirectories'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, LOCALES), 'deepy-balance: dictionaries')
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'deepy-balance',
          order: 20,
          locale: NS,
          inject: () => ({
            getBalance: (metadata) => ctx.remote.account.getBalance(metadata),
            clientMetadata: () => ctx.accountUi.clientMetadata(ctx.locale.getSnapshot().active),
            getAccountView: () => ctx.accountUi.getSnapshot().view,
            getModelDirectory: (sessionId) => ctx.modelDirectories.directoryFor(sessionId),
            getProviderBalance: (provider) => fetch('http://127.0.0.1:18769/balance?provider=' + encodeURIComponent(provider), { cache: 'no-store' }).then((response) => response.json()),
          }),
        }, BalanceChip))
      },
    }
  },
})
