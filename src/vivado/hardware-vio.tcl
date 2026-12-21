# Vivado 2018.3 Hardware Manager. Arguments are data, never Tcl fragments.
proc record {args} {
    global report
    foreach field $args {
        if {[regexp {[\r\n\t]} $field]} {error "Invalid hardware field"}
    }
    puts $report [join $args "\t"]
    flush $report
}

# Read back the physical VIO outputs before staging any changes. No pattern matching
# on user-supplied object names and no writes until the entire batch is validated.
proc vio_hex {value} {
    set value [string tolower $value]
    regsub {^0x} $value {} value
    if {![regexp {^[0-9a-f]+$} $value]} {error "Unknown VIO value: $value"}
    set value [string trimleft $value 0]
    if {$value eq ""} {return 0}
    return $value
}

proc vio_direction {p} {
    if {[lsearch -exact [list_property $p] OUTPUT_VALUE] >= 0} {return OUT}
    return IN
}

proc vio_output {core name} {
    set found {}
    foreach p [get_hw_probes -quiet -of_objects $core] {
        if {[get_property NAME $p] eq $name} {lappend found $p}
    }
    if {[llength $found] != 1} {error "VIO output not found or ambiguous: $name"}
    set p [lindex $found 0]
    if {[vio_direction $p] ne "OUT"} {error "Read-only VIO input: $name"}
    return $p
}

proc vio_stage {core} {
    global writeCount
    set batch {}
    for {set i 0} {$i < $writeCount} {incr i} {
        set name [set ::output$i]
        set n [set ::value$i]
        set p [vio_output $core $name]
        set w [get_property WIDTH $p]
        if {$n < -(1 << ($w-1)) || $n >= (1 << $w)} {error "VIO value outside $w-bit range: $name"}
        set bits [format %llx [expr {$n & ((1 << $w) - 1)}]]
        lappend batch [list $p $name [vio_hex [get_property OUTPUT_VALUE $p]] $bits]
    }
    set outputs {}
    foreach entry $batch {
        lassign $entry p name before bits
        set_property OUTPUT_VALUE $bits $p
        lappend outputs $p
    }
    commit_hw_vio $outputs
    refresh_hw_vio -update_output_values $core
    foreach entry $batch {
        lassign $entry p name before bits
        set actual [vio_hex [get_property OUTPUT_VALUE $p]]
        record change $name $before $bits $actual
        if {$actual ne $bits} {error "VIO readback mismatch: $name"}
    }
}

proc vio_drive {core p value} {
    set_property OUTPUT_VALUE $value $p
    commit_hw_vio $p
    refresh_hw_vio -update_output_values $core
    if {[vio_hex [get_property OUTPUT_VALUE $p]] ne $value} {error "VIO pulse readback mismatch"}
}

proc vio_pulse {core p} {
    global pulse duration
    set failed [catch {
        vio_drive $core $p 1
        record pulseHigh $pulse
        after $duration
    } why]
    if {[catch {vio_drive $core $p 0} restoreError]} {
        error "Cannot confirm VIO output returned low: $pulse ($restoreError)"
    }
    record restored $pulse
    if {$failed} {error $why}
}

proc vio_report {cores} {
    foreach core $cores {
        refresh_hw_vio -update_output_values $core
        record vio [get_property CELL_NAME $core]
        foreach p [get_hw_probes -quiet -of_objects $core] {
            set dir [vio_direction $p]
            set field [expr {$dir eq "IN" ? "INPUT_VALUE" : "OUTPUT_VALUE"}]
            record vioProbe [get_property NAME $p] $dir [get_property WIDTH $p] [vio_hex [get_property $field $p]]
        }
    }
}
