// python-dialect-bound.ts — which names a statement of a cell inside the Python dialect binds in the run's namespace.

/**
 * Python: `_ml_bound_names(ast)` gives the function `stmt` → the names one top-level statement binds or deletes at the level of the cell, at any depth.
 * It takes the place of the fork's own list (`restricted._top_targets`), which reads only the statement itself, so a name
 * bound inside a `for` or an `if`, or deleted, stayed local to the cell (#2745). The fork declares each name `global`, so
 * a cell keeps, updates and deletes the same names as after approval.
 *
 * A def, a class and a lambda bind their own names in their own scope, so only what runs outside their body counts
 * (decorators, defaults, bases); a comprehension's targets are its own, and a walrus inside one binds in the
 * scope around it. An annotated name without its own rule yet is left as the fork leaves it: `x: int` beside `global x`
 * does not compile.
 */
export const DIALECT_BOUND = /* python */ `
def _ml_bound_names(ast):
    def _ml_bound(_stmt):
        _out = []
        _defs = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
        _comps = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
        # Each node with whether it is inside a comprehension, whose plain targets are its own. A stack, not recursion.
        _stack = [(_stmt, False)]
        while _stack:
            _n, _inner = _stack.pop()
            if isinstance(_n, ast.Name):
                if not _inner and isinstance(_n.ctx, (ast.Store, ast.Del)):
                    _out.append(_n.id)
                continue
            _more = None
            if isinstance(_n, _defs):
                _a = _n.args
                _more = _a.defaults + [_d for _d in _a.kw_defaults if _d is not None]
                if not isinstance(_n, ast.Lambda):
                    _out.append(_n.name)
                    _more += _n.decorator_list
            elif isinstance(_n, ast.ClassDef):
                _out.append(_n.name)
                _more = _n.decorator_list + ([] if _n.type_params else _n.bases + [_k.value for _k in _n.keywords])
            elif isinstance(_n, _comps):
                _inner = True
            elif isinstance(_n, ast.NamedExpr):
                _out.append(_n.target.id)
                _more = [_n.value]
            elif isinstance(_n, (ast.Import, ast.ImportFrom)):
                _out += [_al.asname or _al.name.split(".")[0] for _al in _n.names if _al.name != "*"]
            elif isinstance(_n, ast.AnnAssign) and isinstance(_n.target, ast.Name):
                _more = [_n.value] if _n.value is not None else []
            elif isinstance(_n, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and _n.name is not None:
                _out.append(_n.name)
            elif isinstance(_n, ast.MatchMapping) and _n.rest is not None:
                _out.append(_n.rest)
            _stack += [(_c, _inner) for _c in (ast.iter_child_nodes(_n) if _more is None else _more)]
        return [ast.Name(_k) for _k in dict.fromkeys(_out)]
    return _ml_bound
`;
