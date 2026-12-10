// 架构阶段的最小样例：全部是合法 SystemVerilog，模块体为空。
// svtools-struct 只读取声明与例化；补实现时在同一文件里填 body，不需要翻译。
interface stream_if #(parameter int DATA_W = 32) ();
    logic               valid;
    logic               ready;
    logic [DATA_W-1:0]  data;

    modport source (output valid, data, input  ready);
    modport sink   (input  valid, data, output ready);
endinterface

package fifo_pkg;
    typedef struct packed {
        logic [31:0] data;
        logic        last;
    } beat_t;
endpackage

module fifo_axis #(parameter int DEPTH = 16) (
    input  logic         clk,
    input  logic         rst_n,
    stream_if.sink       s_in,
    stream_if.source     m_out
);
    // TODO: 同步 FIFO 实现；架构阶段允许空体。
endmodule

module fifo_top (
    input  logic         clk,
    input  logic         rst_n,
    stream_if.sink       s_in,
    stream_if.source     m_out
);
    fifo_axis #(.DEPTH(16)) u_fifo (
        .clk   (clk),
        .rst_n (rst_n),
        .s_in  (s_in),
        .m_out (m_out)
    );
endmodule
